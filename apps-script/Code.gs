// Paste this into the Google Sheet: Extensions → Apps Script → replace everything → Save → Deploy.
// It adds one row to the "Responses" tab for every arunprabhat.space/join sign-up.
const TOKEN = 'jLyETK-DFcVi8ZD2evYz0RReTrXFNTpG';
const SHEET = 'Responses';

function doPost(e) {
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.token !== TOKEN) return out({ ok: false, error: 'forbidden' });
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      SpreadsheetApp.getActive().getSheetByName(SHEET).appendRow([
        new Date(), clean(d.name), "'" + String(d.mobile || '').replace(/\D/g, ''), d.dob || '',
        clean(d.current), clean(d.previous), clean(d.district), clean(d.assembly), clean(d.message), clean(d.source)
      ]);
    } finally { lock.releaseLock(); }
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

// Stop anyone typing spreadsheet formulas into the form.
function clean(v) { const s = String(v || '').slice(0, 1000); return /^[=+\-@]/.test(s) ? "'" + s : s; }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
