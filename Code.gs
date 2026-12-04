/**
 * First Aid Unit System - Google Sheet database backend (Apps Script Web App)
 * ระบบหน่วยปฐมพยาบาล ศบส.9 - ฐานข้อมูลบน Google Sheet
 *
 * วิธีติดตั้ง: ดู README.txt
 * 1) เปิด Google Sheet > ส่วนขยาย > Apps Script > วางโค้ดนี้ทั้งหมด
 * 2) แก้ค่า TOKEN ด้านล่างเป็นรหัสลับของคุณเอง (ยาว ๆ เดายาก)
 * 3) Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone
 * 4) นำ URL (ลงท้าย /exec) และ TOKEN ไปใส่ในหน้า "ตั้งค่าฐานข้อมูล" ของระบบ
 */
const TOKEN = 'UEWeBFVojmkEdmIKUlSeCjQzQ71bHvPW5r6LzPv5ZWl9M7EgpHtKsTb51yOJSdrM';   // <<< เปลี่ยนก่อนใช้งานจริง
const SHEET_NAME = 'kv';
const CHUNK = 50000;                                  // ขีดจำกัดเซลล์ Google Sheet = 50,000 ตัวอักษร
const HEAD = ['path', 'idx', 'n', 'chunk', 'ts', 'del'];

function sheet_() {
  const ss = SpreadsheetApp.getActive();
  let s = ss.getSheetByName(SHEET_NAME);
  if (!s) {
    s = ss.insertSheet(SHEET_NAME);
    s.appendRow(HEAD);
    s.getRange('D:D').setNumberFormat('@');           // เก็บเป็นข้อความล้วน
    s.setFrozenRows(1);
  }
  return s;
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function okToken_(t) { return TOKEN !== 'CHANGE-ME-TO-A-LONG-RANDOM-SECRET' && t === TOKEN; }

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (!okToken_(p.token)) return out_({ ok: false, error: TOKEN === 'CHANGE-ME-TO-A-LONG-RANDOM-SECRET' ? 'token-not-set' : 'unauthorized' });
    if (p.action === 'ping') return out_({ ok: true, t: Date.now() });
    const since = Number(p.since) || 0;
    const s = sheet_();
    const last = s.getLastRow();
    const vals = last > 1 ? s.getRange(2, 1, last - 1, 6).getValues() : [];
    const g = {};
    vals.forEach(function (r) {
      if (Number(r[4]) <= since) return;
      const k = String(r[0]);
      const o = g[k] || (g[k] = { p: k, t: 0, d: 0, parts: [] });
      o.t = Math.max(o.t, Number(r[4]));
      o.d = Number(r[5]) ? 1 : 0;
      o.parts.push([Number(r[1]), String(r[3])]);
    });
    const rows = Object.keys(g).map(function (k) {
      const o = g[k];
      o.parts.sort(function (a, b) { return a[0] - b[0]; });
      return { p: o.p, t: o.t, d: o.d, v: o.d ? '' : o.parts.map(function (x) { return x[1]; }).join('') };
    });
    return out_({ ok: true, t: Date.now(), rows: rows });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse(e.postData.contents);
    if (!okToken_(body.token)) return out_({ ok: false, error: 'unauthorized' });
    lock.waitLock(20000);
    const s = sheet_();
    (body.ops || []).forEach(function (op) { put_(s, String(op.p), op.op === 'del' ? '' : String(op.v == null ? '' : op.v), op.op === 'del'); });
    return out_({ ok: true, t: Date.now() });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function put_(s, path, v, del) {
  const ts = Date.now();
  const n = Math.max(1, Math.ceil(v.length / CHUNK));
  const data = [];
  for (let i = 0; i < n; i++) data.push([path, i, n, v.substr(i * CHUNK, CHUNK), ts, del ? 1 : 0]);
  const last = s.getLastRow();
  const col = last > 1 ? s.getRange(2, 1, last - 1, 1).getValues() : [];
  const rows = [];
  col.forEach(function (r, i) { if (String(r[0]) === path) rows.push(i + 2); });
  if (rows.length === data.length) {
    rows.forEach(function (r, i) { s.getRange(r, 1, 1, 6).setValues([data[i]]); });
  } else {
    rows.reverse().forEach(function (r) { s.deleteRow(r); });
    s.getRange(s.getLastRow() + 1, 1, data.length, 6).setValues(data);
  }
}
