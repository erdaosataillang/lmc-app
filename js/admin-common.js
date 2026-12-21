import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import "./analytics.js?v=20261118-2";
import { setErrorReporterAuth } from "./error-reporter.js";

const ADMIN_ORIGIN = "https://app.urakatabu.com";
export const ADMIN_BASE_PATH = window.location.pathname.startsWith("/lmc/app/admin") ? "/lmc/app/admin" : "/admin";
const isLocalDevelopment = ["localhost", "127.0.0.1"].includes(window.location.hostname);
const isCanonicalAdmin = window.location.origin === ADMIN_ORIGIN && ADMIN_BASE_PATH === "/lmc/app/admin";
if (window.location.pathname.startsWith("/admin") && !isCanonicalAdmin && !isLocalDevelopment) {
    const suffix = window.location.pathname.slice("/admin".length);
    window.location.replace(`${ADMIN_ORIGIN}/lmc/app/admin${suffix}${window.location.search}${window.location.hash}`);
}

if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/image-cache-sw.js', {scope: '/'}).catch(error => {
        console.warn('Image cache registration failed:', error);
    });
}

const firebaseConfig = {
    apiKey: "AIzaSyAWtITnn5uMOPBgOY0Bd7Rt5IN1ry8XoJI",
    authDomain: "urakata-app.firebaseapp.com",
    projectId: "urakata-app",
    storageBucket: "urakata-app.firebasestorage.app",
    messagingSenderId: "407777765696",
    appId: "1:407777765696:web:045c2d94729022b4eab2a5"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const LIFF_ID = "2008162165-WaEbbUrr"; 
setErrorReporterAuth(auth);

export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

export function safeImageUrl(value, fallback = 'https://ul.h3z.jp/Vnukmtvq.jpg') {
    try {
        const url = new URL(value || fallback, location.href);
        return ['https:', 'http:'].includes(url.protocol) ? escapeHtml(url.href) : fallback;
    } catch (_) { return fallback; }
}

export function initAdminPage(activePageId, callback) {
    // 画面ロック解除用の関数
    const unlockUI = () => {
        const loader = document.getElementById('initial-loader');
        if (loader) {
            loader.style.opacity = '0';
            setTimeout(() => loader.remove(), 300);
        }
    };

    // タイムアウト設定 (5秒経っても認証が終わらなければ強制解除)
    const timeout = setTimeout(() => {
        console.warn("Auth check timed out.");
        unlockUI();
    }, 5000);

    onAuthStateChanged(auth, async (user) => {
        clearTimeout(timeout);
        setErrorReporterAuth(auth);
        const tokenResult = user && !user.isAnonymous ? await user.getIdTokenResult() : null;
        void window.LMCAnalytics?.setUser(user, {
            accountType: tokenResult?.claims?.admin === true ? "administrator" : "member"
        }).catch(() => {});
        if (!user || user.isAnonymous || tokenResult?.claims?.line !== true || tokenResult?.claims?.admin !== true || !tokenResult?.claims?.adminRole) {
            if (window.location.pathname !== `${ADMIN_BASE_PATH}/login.html`) {
                const redirect = encodeURIComponent(window.location.pathname + window.location.search);
                window.location.href = `${ADMIN_BASE_PATH}/login.html?redirect=${redirect}`;
            }
            unlockUI();
        } else {
            renderSidebar(activePageId, user);
            unlockUI();
            
            const dbStatus = document.getElementById('db-status');
            if(dbStatus) {
                dbStatus.innerHTML = '<i class="fa-solid fa-circle text-[8px] text-green-500 animate-pulse"></i> Connected';
            }

            if (callback) callback(user);
        }
    });
}

const adminLinks = [
    ['dashboard', '/', 'house', 'ダッシュボード', 'blue'],
    ['bands', '/band/', 'users-rectangle', 'バンド管理', 'purple'],
    ['cuesheets', '/cue/', 'file-invoice', 'Cueシート', 'pink'],
    ['users', '/user/', 'user-gear', '個人管理', 'indigo'],
    ['reservation', '/booking/', 'calendar-check', '予約管理', 'red'],
    ['maintenance', '/maintenance/', 'screwdriver-wrench', 'メンテナンス', 'gray'],
    ['events', '/event/', 'bullhorn', 'イベント管理', 'sky'],
    ['timetable', '/timetable/', 'list-ol', 'タイムテーブル', 'sky'],
];

const desktopAdminLayout = window.matchMedia('(min-width: 1024px)');
let closeMenuOnDesktop;

function renderSidebar(activePage, user) {
    const container = document.getElementById('sidebar-container');
    if (!container) return;

    if (closeMenuOnDesktop) desktopAdminLayout.removeEventListener('change', closeMenuOnDesktop);
    const navigation = `<nav class="admin-navigation flex-1 px-4 space-y-1.5 overflow-y-auto" aria-label="管理メニュー">
        ${adminLinks.map(([id, path, icon, label, color]) => {
            const active = activePage === id;
            return `<a href="${ADMIN_BASE_PATH}${path}" ${active ? 'aria-current="page"' : ''} class="nav-btn w-full flex items-center p-3.5 rounded-2xl ${active ? `bg-${color}-50 text-${color}-600 font-bold shadow-sm` : 'text-gray-500 hover:bg-gray-50 hover:text-gray-900'}"><i class="fa-solid fa-${icon} w-6 text-center" aria-hidden="true"></i><span class="ml-3 text-sm font-bold">${label}</span></a>`;
        }).join('')}
    </nav>`;
    const account = `<div class="admin-navigation-account p-6 border-t border-gray-100">
        <div class="flex items-center gap-3 bg-gray-50 p-3 rounded-2xl border border-gray-100">
            <div class="w-10 h-10 rounded-full bg-indigo-500 flex items-center justify-center text-white font-bold shadow-inner">${escapeHtml(user.displayName ? user.displayName[0] : 'A')}</div>
            <div class="flex-1 min-w-0"><p class="text-sm font-bold text-gray-800 truncate text-left">${escapeHtml(user.displayName || 'Admin')}</p></div>
            <button type="button" onclick="handleSignOut()" aria-label="ログアウト" class="admin-menu-button text-gray-400 hover:text-red-500"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i></button>
        </div>
    </div>`;
    container.innerHTML = `
    <aside class="admin-desktop-sidebar w-[260px] bg-white border-r border-gray-200 flex flex-col fixed h-full z-30 shadow-sm text-left font-sans">
        <div class="p-8">
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-blue-200"><i class="fa-solid fa-guitar text-xl"></i></div>
                <div><h1 class="text-xl font-extrabold tracking-tighter leading-none">LMC <span class="text-blue-600">Admin</span></h1></div>
            </div>
        </div>
        ${navigation}
        ${account}
    </aside>
    <header class="admin-mobile-bar">
        <a href="${ADMIN_BASE_PATH}/" class="admin-mobile-brand">LMC <span>Admin</span></a>
        <button id="admin-menu-open" class="admin-menu-button" type="button" aria-haspopup="dialog" aria-controls="admin-mobile-menu" aria-expanded="false">
            <i class="fa-solid fa-bars" aria-hidden="true"></i> メニュー
        </button>
    </header>
    <dialog id="admin-mobile-menu" class="admin-mobile-menu" aria-labelledby="admin-menu-title">
        <div class="admin-menu-header">
            <h2 id="admin-menu-title">管理メニュー</h2>
            <form method="dialog"><button type="submit" class="admin-menu-button" aria-label="メニューを閉じる" autofocus><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></form>
        </div>
        ${navigation}
        ${account}
    </dialog>`;
    const toggle = container.querySelector('#admin-menu-open');
    const menu = container.querySelector('#admin-mobile-menu');
    toggle.addEventListener('click', () => {
        menu.showModal();
        toggle.setAttribute('aria-expanded', 'true');
    });
    menu.addEventListener('close', () => toggle.setAttribute('aria-expanded', 'false'));
    menu.addEventListener('click', event => {
        if (event.target === menu && event.clientX < menu.getBoundingClientRect().left) menu.close();
    });
    closeMenuOnDesktop = event => {
        if (event.matches && menu.open) menu.close();
    };
    desktopAdminLayout.addEventListener('change', closeMenuOnDesktop);
}

window.handleSignOut = async () => {
    if (confirm("ログアウトしますか？")) {
        try { await signOut(auth); window.location.href = `${ADMIN_BASE_PATH}/login.html`; } catch (e) { console.error(e); }
    }
};
