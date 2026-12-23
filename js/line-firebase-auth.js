const TOKEN_ENDPOINT = "https://asia-northeast1-urakata-app.cloudfunctions.net/createLineFirebaseToken";
const errorReporterReady = typeof window !== "undefined"
    ? import("./error-reporter.js")
    : Promise.resolve(null);

/**
 * LINEが検証したユーザーIDをFirebase Authの固定UIDとして使用する。
 * 既存の有効なセッションは再利用し、FunctionsとLINEへの不要な通信を避ける。
 */
export async function signInFirebaseWithLine(auth, signInWithCustomToken, lineUserId, options = {}) {
    if (!auth || !lineUserId) throw new Error("LINE user is not ready");
    const liffClient = globalThis.liff;
    if (!liffClient) throw new Error("LIFF SDK is not ready");
    const activateErrorReporter = () => errorReporterReady
        .then(module => module?.setErrorReporterAuth(auth))
        .catch(() => {});
    activateErrorReporter();
    if (typeof auth.authStateReady === "function") await auth.authStateReady();

    const requiredClaims = Array.isArray(options.requiredClaims)
        ? options.requiredClaims.filter(claim => typeof claim === "string" && claim)
        : [];
    const missingRequiredClaim = claims => requiredClaims.find(claim => claims[claim] !== true ||
        (claim === "admin" && (typeof claims.adminRole !== "string" || !claims.adminRole.trim())));
    const forceReauthentication = options.forceReauthentication === true;
    const activateAnalytics = user => {
        const accountType = requiredClaims.includes("admin") ? "administrator" : "member";
        void globalThis.window?.LMCAnalytics?.setUser(user, {accountType}).catch(() => {});
    };

    const existingUser = auth.currentUser;
    if (!forceReauthentication && existingUser && !existingUser.isAnonymous && existingUser.uid === lineUserId) {
        try {
            // 管理画面など権限が必要な入口では、変更後のクレームを必ず取り直す。
            const tokenResult = await existingUser.getIdTokenResult(requiredClaims.length > 0);
            const hasRequiredClaims = !missingRequiredClaim(tokenResult.claims);
            if (tokenResult.claims.line === true && tokenResult.claims.registered === true && hasRequiredClaims) {
                activateErrorReporter();
                activateAnalytics(existingUser);
                return existingUser;
            }
        } catch (error) {
            // 権限変更でリフレッシュトークンが失効している場合は、LINEから再認証する。
            console.warn("Firebase session refresh failed; re-authenticating with LINE.", error);
        }
    }

    // ES Modules では `window.liff` が暗黙のグローバル変数 `liff` として
    // 解決されないWebViewがあるため、初期化済みの参照を明示的に使う。
    const idToken = liffClient.getIDToken();
    const accessToken = liffClient.getAccessToken();
    if (!idToken && !accessToken) {
        throw new Error("LINE authentication tokens are unavailable. Please log in again.");
    }

    const response = await fetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        cache: "no-store",
        body: JSON.stringify({idToken, accessToken})
    });
    if (!response.ok) throw new Error(`LINE authentication failed (${response.status})`);

    const {customToken} = await response.json();
    if (!customToken) throw new Error("Firebase custom token was not returned");
    const credential = await signInWithCustomToken(auth, customToken);
    if (credential.user.uid !== lineUserId) {
        await auth.signOut();
        throw new Error("LINE and Firebase user IDs did not match");
    }

    if (requiredClaims.length > 0) {
        const tokenResult = await credential.user.getIdTokenResult();
        const missingClaim = missingRequiredClaim(tokenResult.claims);
        if (missingClaim) {
            const error = new Error(`Required Firebase claim is missing: ${missingClaim}`);
            error.code = "auth/required-claim-missing";
            error.claim = missingClaim;
            throw error;
        }
    }
    activateErrorReporter();
    activateAnalytics(credential.user);
    return credential.user;
}
