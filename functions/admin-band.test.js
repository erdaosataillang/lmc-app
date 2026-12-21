"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadPage(fixture) {
  const nodes = new Map();
  const listeners = new Map();
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, {innerHTML: "", addEventListener() {}, classList: {add() {}, remove() {}}});
      return nodes.get(id);
    },
    addEventListener(type, listener) { listeners.set(type, listener); },
  };
  const common = fs.readFileSync(path.join(__dirname, "..", "js", "admin-common.js"), "utf8");
  const helpers = common.slice(common.indexOf("export function escapeHtml"), common.indexOf("export function initAdminPage")).replaceAll("export function", "function");
  const html = fs.readFileSync(path.join(__dirname, "..", "admin", "band", "index.html"), "utf8");
  const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^\s*import .*;$/gm, "");
  const context = vm.createContext({document, window: {}, initAdminPage() {}, setTimeout() {}, clearTimeout() {}, URL, console, fixture, location: {href: "https://app.urakatabu.com/lmc/app/admin/band/"}});
  vm.runInContext(helpers + source, context);
  vm.runInContext('bandsData = fixture.bands; usersData = fixture.users; eventsData = fixture.events; renderBandsList(); renderBandDetailContent(fixture.bands[0].id);', context);
  return {context, listeners, rows: nodes.get("bands-list-body").innerHTML, detail: nodes.get("band-modal-content").innerHTML};
}

function allElements(node) {
  return [node, ...(node.childNodes || []).flatMap(allElements)];
}

test("既存の保存値が不正でもリンク・曲名・画像・識別子をHTMLやコードとして解釈しない", async () => {
  const marker = '\'" data-unexpected="yes"><unexpected-tag>';
  const fixture = {
    bands: [{id: marker, name: marker, icon: marker, memberIds: ["member"], events: [marker], latestCueSheetId: marker, latestCuesheetUrl: "javascript:invalid", songs: [{id: marker, title: marker}], isArchived: false}],
    users: [{id: "member", name: marker, studentId: marker, icon: marker}],
    events: [{id: marker, event: marker}],
  };
  const {rows, detail} = loadPage(fixture);
  const {parse} = await import("parse5");
  const elements = allElements(parse(`<html><body><table><tbody>${rows}</tbody></table>${detail}</body></html>`));
  for (const node of elements) {
    assert.notEqual(node.tagName, "unexpected-tag");
    for (const attr of node.attrs || []) {
      assert.notEqual(attr.name, "data-unexpected");
      if (attr.name.startsWith("on")) assert.ok(!attr.value.includes(marker));
      if (attr.name === "href") assert.ok(attr.value === "#" || attr.value.startsWith("https://"));
    }
  }
  const cueLinks = elements.filter(node => node.tagName === "a").map(node => node.attrs.find(attr => attr.name === "href")?.value).filter(href => href?.includes("cue.html"));
  assert.equal(cueLinks.length, 2);
  assert.ok(cueLinks.every(href => new URL(href).searchParams.get("cueID") === marker));
  const action = elements.find(node => node.attrs?.some(attr => attr.name === "data-band-action" && attr.value === "song"));
  assert.equal(action.attrs.find(attr => attr.name === "data-song-id").value, marker);
});

test("ボタン操作はデータのIDをそのまま受け取り、URLパラメーターの境界を保つ", () => {
  const id = 'band"with\'quotes';
  const page = loadPage({bands: [{id, name: "Band", memberIds: [], events: ["event&a=b"]}], users: [], events: []});
  const url = vm.runInContext("cueSheetUrl(bandsData[0])", page.context);
  assert.equal(new URL(url).searchParams.get("bandID"), id);
  assert.equal(new URL(url).searchParams.get("eventID"), "event&a=b");
  assert.equal(new URL(url).searchParams.has("a"), false);
  let received;
  page.context.window.openAddSongModal = (...args) => { received = args; };
  page.listeners.get("click")({
    target: {closest: selector => selector === "a" ? null : {dataset: {bandAction: "song", bandId: id, songId: "song-id"}}},
    stopPropagation() {},
  });
  assert.deepEqual(received, [id, "song-id"]);
});
