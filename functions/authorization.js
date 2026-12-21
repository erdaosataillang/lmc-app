"use strict";

const ADMIN_ROLES = new Set(["admin", "lmc_all", "lmc_admin", "urakata_all"]);

function roleValues(value) {
  if (typeof value === "string") return value.split(/[\s,]+/).filter(Boolean);
  if (Array.isArray(value)) return value.flatMap(roleValues);
  if (value && typeof value === "object") return Object.keys(value).filter(key => value[key] === true || value[key] === "true");
  return [];
}

function accountEnabled(data) {
  return !!data && data.disabled !== true && data.active !== false;
}

function authorizationClaims(data, now = Date.now()) {
  const enabled = accountEnabled(data);
  const adminRole = enabled ? [...roleValues(data.role), ...roleValues(data.roll)].find(role => {
    const normalized = role.toLowerCase();
    return ADMIN_ROLES.has(normalized) || (/^lmc_limit_\d{13}$/.test(normalized) && Number(normalized.slice(10)) > now);
  }) || "" : "";
  return {line: true, registered: enabled, admin: !!adminRole, adminRole};
}

function authorizationState(data) {
  return JSON.stringify({exists: !!data, role: data?.role ?? null, roll: data?.roll ?? null, disabled: data?.disabled === true, active: data?.active !== false});
}

async function synchronizeAuthorization({db, auth}, {uid, before, after}, now = Date.now()) {
  if (before !== null && authorizationState(before) === authorizationState(after)) return false;
  // Events can arrive out of order. Always derive grants from the current record.
  const current = await db.doc(`users/${uid}`).get();
  await auth.setCustomUserClaims(uid, authorizationClaims(current.exists ? current.data() : null, now));
  await auth.revokeRefreshTokens(uid);
  if (before !== null && current.exists) {
    await db.runTransaction(async transaction => {
      const latest = await transaction.get(current.ref);
      if (latest.exists) transaction.update(current.ref, {
        authValidAfter: Math.max(latest.get("authValidAfter") || 0, Math.floor(now / 1000)),
      });
    });
  }
  return true;
}

module.exports = {authorizationClaims, authorizationState, accountEnabled, synchronizeAuthorization};
