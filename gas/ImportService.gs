/****************************************************
 * ImportService.gs — Nhập / cập nhật danh sách dự án tự động
 *
 * Nguồn: Google Sheets (dán URL) hoặc Excel (.xlsx tải lên / liên kết Drive).
 * Mỗi nguồn lưu một "bản đồ trường": trường dữ liệu → cột / vùng / ô.
 *   Cách ghi vùng:  B            cả cột B
 *                   B5:B200     vùng B5 đến B200
 *                   B3          một ô cố định (dùng cho mọi dòng — vd. mã dự án nằm ở ô B3)
 *                   "Tên dự án" tiêu đề cột (đặt trong ngoặc kép; hoặc gõ thẳng nếu dài hơn 3 chữ)
 * Bấm "Cập nhật dữ liệu" → đọc lại nguồn, thêm mới / cập nhật đúng các trường được chỉ định,
 * không bao giờ xóa dữ liệu hiện có.
 ****************************************************/

const IMPORT_FIELDS = [
  { key:'maDA',         label:'Mã dự án',      required:true },
  { key:'tenDA',        label:'Tên dự án',     required:true },
  { key:'maGT',         label:'Mã gói thầu' },
  { key:'tenGT',        label:'Tên gói thầu' },
  { key:'tenNhaThau',   label:'Tên nhà thầu' },
  { key:'emailNhaThau', label:'Email nhà thầu' },
  { key:'msdnNhaThau',  label:'MSDN nhà thầu' }
];
const SRC_HEADERS = ['id','ten','loai','ref','fileId','sheet','headerRow','firstRow','lastRow','fillDown','map','trangThai','lanCuoi','ketQua'];
const PKG_KEYS = ['maGT','tenGT','tenNhaThau','emailNhaThau','msdnNhaThau'];

/* ---------------- tiện ích chuỗi / cột ---------------- */
function colToIdx_(letters){
  let n = 0; const s = String(letters).toUpperCase();
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1;
}
function idxToCol_(i){
  let s = ''; i = i + 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}
function cleanStr_(v){ return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
/** Mã (dự án / gói thầu): bỏ ".0" cuối số, bỏ dấu phân cách hàng nghìn kiểu vi_VN (8.179.901) */
function cleanCode_(v){
  let s = cleanStr_(v);
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  return s;
}
function stamp_(){ return Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'dd/MM/yyyy HH:mm'); }

/* ---------------- phân tích vùng/ô ---------------- */
function parseSpec_(spec){
  const raw = String(spec == null ? '' : spec).trim();
  if (!raw) return null;
  let m;
  if ((m = raw.match(/^"(.*)"$/)) || (m = raw.match(/^'(.*)'$/))) return { t:'hdr', text:m[1], raw };
  if ((m = raw.match(/^\$?([A-Za-z]{1,3})\$?$/))) return { t:'col', c:colToIdx_(m[1]), raw };
  if ((m = raw.match(/^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})$/))) {
    if (m[1].toUpperCase() !== m[2].toUpperCase()) throw new Error('Vùng "' + raw + '" phải nằm trong một cột.');
    return { t:'col', c:colToIdx_(m[1]), raw };
  }
  if ((m = raw.match(/^\$?([A-Za-z]{1,3})\$?(\d+)$/))) return { t:'cell', c:colToIdx_(m[1]), r:+m[2], raw };
  if ((m = raw.match(/^\$?([A-Za-z]{1,3})\$?(\d+):\$?([A-Za-z]{1,3})\$?(\d*)$/))) {
    if (m[1].toUpperCase() !== m[3].toUpperCase()) throw new Error('Vùng "' + raw + '" phải nằm trong một cột.');
    const r1 = +m[2], r2 = m[4] ? +m[4] : null;
    if (r2 && r2 < r1) throw new Error('Vùng "' + raw + '" có dòng cuối nhỏ hơn dòng đầu.');
    if (r2 && r2 === r1) return { t:'cell', c:colToIdx_(m[1]), r:r1, raw };
    return { t:'col', c:colToIdx_(m[1]), r1, r2, raw };
  }
  return { t:'hdr', text:raw, raw };
}

/** Gắn bản đồ trường vào dữ liệu thực (values = mảng 2 chiều) */
function resolveMap_(map, values, headerRow){
  const hdr = values[headerRow - 1] || [];
  const normH = hdr.map(_normHeader_);
  const width = values.reduce((w, r) => Math.max(w, r.length), 0);
  const out = {};
  IMPORT_FIELDS.forEach(f => {
    const spec = parseSpec_((map || {})[f.key]);
    if (!spec) return;
    const byHeader = text => {
      const idx = normH.indexOf(_normHeader_(text));
      if (idx < 0) throw new Error('Không tìm thấy cột có tiêu đề "' + text + '" ở dòng ' + headerRow + ' (trường ' + f.label + ').');
      return { t:'col', c:idx };
    };
    if (spec.t === 'hdr') out[f.key] = byHeader(spec.text);
    else if (spec.t === 'col' && spec.r1 === undefined && spec.c >= width && normH.indexOf(_normHeader_(spec.raw)) >= 0) out[f.key] = byHeader(spec.raw);
    else if (spec.t === 'cell') out[f.key] = { t:'cell', v:cleanStr_((values[spec.r - 1] || [])[spec.c]) };
    else out[f.key] = spec;
  });
  return out;
}

/* ---------------- mở nguồn dữ liệu ---------------- */
function ownerEmail_(){
  try { return Session.getEffectiveUser().getEmail(); } catch (e) { return '(tài khoản chạy script)'; }
}

function parseSheetUrl_(ref){
  const s = String(ref || '').trim();
  let m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (m) return { id:m[1], gid:(s.match(/[#?&]gid=(\d+)/) || [])[1] };
  m = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m) return { id:m[1] };
  if (/^[a-zA-Z0-9_-]{25,}$/.test(s)) return { id:s };
  throw new Error('Không nhận dạng được liên kết. Hãy dán URL Google Sheets hoặc liên kết tệp Excel trên Google Drive.');
}

function sourceFolder_(){ return ensureFolder_(getRoot_(), CFG.SRC_FOLDER_NAME); }

/** Chuyển Excel (.xlsx/.xls) thành Google Sheets bằng Drive API (không cần bật dịch vụ nâng cao). Trả về ID Sheets. */
function convertXlsxToSheet_(blob, name, parentId){
  const boundary = 'pmsesign' + Date.now();
  const meta = { name: name || ('import_' + Date.now()), mimeType: 'application/vnd.google-apps.spreadsheet' };
  if (parentId) meta.parents = [parentId];
  const head = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(meta) + '\r\n--' + boundary + '\r\nContent-Type: ' + (blob.getContentType() || 'application/octet-stream') + '\r\n\r\n').getBytes();
  const tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
  const resp = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true', {
    method: 'post',
    contentType: 'multipart/related; boundary=' + boundary,
    payload: head.concat(blob.getBytes(), tail),
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() >= 300) throw new Error('Không đọc được tệp Excel (' + resp.getResponseCode() + '): ' + resp.getContentText().slice(0, 200));
  return JSON.parse(resp.getContentText()).id;
}

const XLSX_MIME_ = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel', 'application/octet-stream'
];

/** Mở nguồn → { name, tabs:[{name,gid}], values(tab), cleanup() } */
function openWorkbook_(src){
  let id = src.fileId, gid = null;
  if (!id) { const p = parseSheetUrl_(src.ref); id = p.id; gid = p.gid; }
  let file;
  try { file = DriveApp.getFileById(id); }
  catch (e) { throw new Error('Không truy cập được tệp nguồn. Hãy chia sẻ quyền xem/sửa cho tài khoản ' + ownerEmail_() + ' rồi thử lại.'); }
  const mime = file.getMimeType();
  let sheetId = id, tmpId = null;
  if (mime !== 'application/vnd.google-apps.spreadsheet') {
    if (XLSX_MIME_.indexOf(mime) < 0 && !/\.xlsx?$/i.test(file.getName())) throw new Error('Tệp nguồn không phải Google Sheets hoặc Excel (' + mime + ').');
    tmpId = convertXlsxToSheet_(file.getBlob(), 'tmp_import_' + Date.now(), null);
    sheetId = tmpId;
  }
  let ss;
  try { ss = SpreadsheetApp.openById(sheetId); }
  catch (e) { throw new Error('Không mở được bảng tính nguồn. Hãy chia sẻ quyền cho ' + ownerEmail_() + '.'); }
  const sheets = ss.getSheets();
  return {
    name: file.getName(),
    gid: gid,
    tabs: sheets.map(s => ({ name:s.getName(), gid:String(s.getSheetId()) })),
    values: tabName => {
      const sh = sheets.find(s => s.getName() === tabName);
      if (!sh) throw new Error('Không có trang tính "' + tabName + '" trong tệp nguồn.');
      return sh.getDataRange().getDisplayValues();
    },
    cleanup: () => { if (tmpId) { try { DriveApp.getFileById(tmpId).setTrashed(true); } catch (e) {} } }
  };
}

function pickTab_(wb, sheetName){
  if (sheetName) {
    const t = wb.tabs.find(x => x.name.toLowerCase() === String(sheetName).toLowerCase());
    if (!t) throw new Error('Không có trang tính "' + sheetName + '". Các trang hiện có: ' + wb.tabs.map(x => x.name).join(', '));
    return t.name;
  }
  if (wb.gid) { const t = wb.tabs.find(x => x.gid === String(wb.gid)); if (t) return t.name; }
  return wb.tabs[0].name;
}

/* ---------------- đọc bản ghi theo bản đồ trường ---------------- */
function parseEmails_(v, warnings, where){
  const ok = [];
  String(v || '').split(/[;,\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean).forEach(e => {
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { if (ok.indexOf(e) < 0) ok.push(e); }
    else if (warnings && warnings.length < 20) warnings.push('Email không hợp lệ "' + e + '"' + (where ? ' (' + where + ')' : '') + ' — đã bỏ qua.');
  });
  return ok.join(', ');
}

function collectRecords_(values, cfg){
  const headerRow = Math.max(1, +cfg.headerRow || 1);
  const map = resolveMap_(cfg.map, values, headerRow);
  if (!map.maDA || !map.tenDA) throw new Error('Cần chỉ định vùng/ô cho Mã dự án và Tên dự án.');
  const first = Math.max(1, +cfg.firstRow || headerRow + 1);
  const last = Math.min(+cfg.lastRow || values.length, values.length);
  const allCells = Object.keys(map).every(k => map[k].t === 'cell');
  const fillDown = cfg.fillDown !== false && cfg.fillDown !== 'false' && cfg.fillDown !== 0;
  const get = (k, r) => {
    const f = map[k]; if (!f) return '';
    if (f.t === 'cell') return f.v;
    if ((f.r1 && r < f.r1) || (f.r2 && r > f.r2)) return '';
    return cleanStr_((values[r - 1] || [])[f.c]);
  };
  const projects = new Map(), packages = new Map(), warnings = [];
  let skipped = 0, carryDA = '', carryTen = '';
  if (!map.maGT && (map.tenGT || map.tenNhaThau || map.emailNhaThau)) warnings.push('Chưa chỉ định Mã gói thầu — chỉ nhập dự án, bỏ qua thông tin gói thầu/nhà thầu.');
  for (let r = first; r <= (allCells ? first : last); r++) {
    let maDA = cleanCode_(get('maDA', r)), tenDA = get('tenDA', r);
    const other = PKG_KEYS.some(k => map[k] && map[k].t === 'col' && get(k, r));
    if (!maDA && fillDown && carryDA && other) { maDA = carryDA; if (!tenDA) tenDA = carryTen; }
    if (!maDA) { if (other || tenDA) skipped++; continue; }
    if (maDA !== carryDA) { carryDA = maDA; carryTen = ''; }
    if (!tenDA && fillDown) tenDA = carryTen;
    if (tenDA) carryTen = tenDA;
    const p = projects.get(maDA) || { maDA, tenDA:'' };
    if (!p.tenDA && tenDA) p.tenDA = tenDA;
    projects.set(maDA, p);
    if (map.maGT) {
      const maGT = cleanCode_(get('maGT', r));
      if (maGT) {
        const key = maDA + '|' + maGT;
        const g = packages.get(key) || { maDA, maGT, tenGT:'', tenNhaThau:'', emailNhaThau:'', msdnNhaThau:'' };
        const tenGT = get('tenGT', r), ntn = get('tenNhaThau', r), em = get('emailNhaThau', r), ms = get('msdnNhaThau', r);
        if (tenGT) g.tenGT = tenGT;
        if (ntn) g.tenNhaThau = ntn;
        if (em) g.emailNhaThau = parseEmails_(em, warnings, 'dòng ' + r) || g.emailNhaThau;
        if (ms) g.msdnNhaThau = ms;
        packages.set(key, g);
      }
    }
  }
  projects.forEach(p => { if (!p.tenDA) warnings.push('Dự án ' + p.maDA + ' không có tên — kiểm tra lại vùng Tên dự án.'); });
  return { projects:Array.from(projects.values()), packages:Array.from(packages.values()), warnings, skipped, mapped:Object.keys(map) };
}

/* ---------------- ghi vào sheet đích ---------------- */
/** Mô hình sheet: đọc dữ liệu, đảm bảo đủ cột, gom thay đổi rồi ghi 1 lần */
function sheetModel_(sh, specs, dry){
  const data = sh.getLastRow() ? sh.getDataRange().getValues() : [[]];
  const hdr = (data[0] || []).slice();
  const idx = {};
  specs.forEach(s => {
    let c = _findCol_(hdr, s.aliases);
    if (c < 0 && s.create) {
      c = hdr.length; hdr.push(s.create);
      if (!dry) {
        if (sh.getMaxColumns() < c + 1) sh.insertColumnsAfter(sh.getMaxColumns(), c + 1 - sh.getMaxColumns());
        sh.getRange(1, c + 1).setValue(s.create);
      }
    }
    idx[s.key] = c;
  });
  return { sh, hdr, rows:data.slice(1), idx, cells:[], appends:[], text:{} };
}
function setCell_(m, rowIdx0, key, val){
  const c = m.idx[key]; if (c < 0) return false;
  const cur = String(m.rows[rowIdx0][c] == null ? '' : m.rows[rowIdx0][c]);
  if (cur === String(val)) return false;
  m.rows[rowIdx0][c] = val;
  m.cells.push({ r:rowIdx0 + 2, c:c + 1, v:val });
  return true;
}
function flushModel_(m){
  m.cells.forEach(x => m.sh.getRange(x.r, x.c).setValue(x.v));
  if (m.appends.length) {
    const width = Math.max(m.hdr.length, ...m.appends.map(a => a.length));
    const start = m.sh.getLastRow() + 1;
    if (m.sh.getMaxRows() < start + m.appends.length - 1) m.sh.insertRowsAfter(m.sh.getMaxRows(), start + m.appends.length - 1 - m.sh.getMaxRows());
    Object.keys(m.text).forEach(k => { const c = m.idx[k]; if (c >= 0) m.sh.getRange(start, c + 1, m.appends.length, 1).setNumberFormat('@'); });
    m.sh.getRange(start, 1, m.appends.length, width).setValues(m.appends.map(a => { const b = a.slice(); while (b.length < width) b.push(''); return b; }));
  }
}

function applyRecords_(rec, srcName, dry){
  const ss = getSpreadsheet_();
  const shDA = ss.getSheetByName(CFG.SHEET_DA), shGT = ss.getSheetByName(CFG.SHEET_GT);
  if (!shDA || !shGT) throw new Error('Thiếu sheet DuAn hoặc GoiThau.');
  const now = stamp_();
  const sum = { projects:{ added:0, updated:0, unchanged:0 }, packages:{ added:0, updated:0, unchanged:0 }, samples:[] };
  const note = s => { if (sum.samples.length < 40) sum.samples.push(s); };

  // ---- DuAn
  const mDA = sheetModel_(shDA, [
    { key:'maDA',  aliases:['maDA','maduan','projectid','ma'], create:'maDA' },
    { key:'tenDA', aliases:['tenDA','tenduan','projectname','ten'], create:'tenDA' },
    { key:'nguon', aliases:['nguon'], create:'nguon' },
    { key:'cap',   aliases:['capNhat'], create:'capNhat' }
  ], dry);
  mDA.text = { maDA:1 };
  const byDA = new Map(); mDA.rows.forEach((r, i) => byDA.set(String(r[mDA.idx.maDA] || '').trim(), i));
  const finalName = new Map();
  rec.projects.forEach(p => {
    const i = byDA.get(p.maDA);
    if (i === undefined) {
      const row = []; row[mDA.idx.maDA] = p.maDA; row[mDA.idx.tenDA] = p.tenDA; row[mDA.idx.nguon] = srcName; row[mDA.idx.cap] = now;
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      mDA.appends.push(row); byDA.set(p.maDA, -1);
      sum.projects.added++; note({ loai:'Dự án mới', ma:p.maDA, ten:p.tenDA });
      finalName.set(p.maDA, p.tenDA);
    } else if (i < 0) { sum.projects.unchanged++; finalName.set(p.maDA, p.tenDA); }
    else {
      const old = String(mDA.rows[i][mDA.idx.tenDA] || '').trim();
      finalName.set(p.maDA, p.tenDA || old);
      if (p.tenDA && p.tenDA !== old) {
        setCell_(mDA, i, 'tenDA', p.tenDA); setCell_(mDA, i, 'cap', now);
        if (!String(mDA.rows[i][mDA.idx.nguon] || '')) setCell_(mDA, i, 'nguon', srcName);
        sum.projects.updated++; note({ loai:'Đổi tên dự án', ma:p.maDA, ten:p.tenDA, cu:old });
      } else sum.projects.unchanged++;
    }
  });
  rec.projects.forEach(p => { if (!finalName.get(p.maDA)) finalName.set(p.maDA, ''); });

  // ---- GoiThau
  const mGT = sheetModel_(shGT, [
    { key:'maDA',  aliases:['maDA','maduan','projectid','ma'], create:'maDA' },
    { key:'maGT',  aliases:['maGT','magoithau','packageid','magoi'], create:'maGT' },
    { key:'tenGT', aliases:['tenGT','tengoithau','packagename','tengoi'], create:'tenGT' },
    { key:'ntn',   aliases:['tenNhaThau','ten nha thau','contractor'], create:'tenNhaThau' },
    { key:'email', aliases:['emailNhaThau','email nha thau','contractoremail','email'], create:'emailNhaThau' },
    { key:'tenDA', aliases:['tenDA','tenduan','projectname'], create:'tenDA' },
    { key:'msdn',  aliases:['msdnNhaThau','msdn'], create:'msdnNhaThau' }
  ], dry);
  mGT.text = { maDA:1, maGT:1 };
  const byGT = new Map(); mGT.rows.forEach((r, i) => byGT.set(String(r[mGT.idx.maDA] || '').trim() + '|' + String(r[mGT.idx.maGT] || '').trim(), i));
  const mapped = new Set(rec.mapped || []);
  rec.packages.forEach(g => {
    const key = g.maDA + '|' + g.maGT, i = byGT.get(key);
    const tenDA = finalName.get(g.maDA) || '';
    if (i === undefined) {
      const row = []; row[mGT.idx.maDA] = g.maDA; row[mGT.idx.maGT] = g.maGT; row[mGT.idx.tenGT] = g.tenGT;
      row[mGT.idx.ntn] = g.tenNhaThau; row[mGT.idx.email] = g.emailNhaThau; row[mGT.idx.tenDA] = tenDA; row[mGT.idx.msdn] = g.msdnNhaThau;
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      mGT.appends.push(row); byGT.set(key, -1);
      sum.packages.added++; note({ loai:'Gói thầu mới', ma:g.maGT, ten:g.tenGT });
    } else if (i < 0) sum.packages.unchanged++;
    else {
      let ch = false;
      const upd = (k, val, flag) => { if (mapped.has(flag) && val && setCell_(mGT, i, k, val)) ch = true; };
      upd('tenGT', g.tenGT, 'tenGT'); upd('ntn', g.tenNhaThau, 'tenNhaThau');
      upd('email', g.emailNhaThau, 'emailNhaThau'); upd('msdn', g.msdnNhaThau, 'msdnNhaThau');
      if (tenDA && setCell_(mGT, i, 'tenDA', tenDA)) ch = true;
      if (ch) { sum.packages.updated++; note({ loai:'Cập nhật gói thầu', ma:g.maGT, ten:g.tenGT }); } else sum.packages.unchanged++;
    }
  });
  // đồng bộ tên dự án ở các gói thầu cũ khi dự án đổi tên
  rec.projects.forEach(p => {
    const tenDA = finalName.get(p.maDA); if (!tenDA) return;
    mGT.rows.forEach((r, i) => { if (String(r[mGT.idx.maDA] || '').trim() === p.maDA) setCell_(mGT, i, 'tenDA', tenDA); });
  });

  if (!dry) { flushModel_(mDA); flushModel_(mGT); }
  sum.names = finalName;
  return sum;
}

/** Tạo / đổi tên thư mục Drive cho các dự án vừa nhập */
function syncFoldersFor_(projects, names){
  const out = { created:0, renamed:0, ok:0, pending:0 };
  const index = folderIndex_(); const t0 = Date.now();
  for (const p of projects) {
    if (Date.now() - t0 > 4 * 60 * 1000) { out.pending++; continue; }
    out[ensureProjectFolder_(p.maDA, names.get(p.maDA) || p.tenDA, index).action]++;
  }
  return out;
}

/* ---------------- lưu trữ cấu hình nguồn ---------------- */
function srcSheet_(){
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(CFG.SHEET_SRC);
  if (!sh) {
    sh = ss.insertSheet(CFG.SHEET_SRC);
    sh.getRange(1, 1, 1, SRC_HEADERS.length).setValues([SRC_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function readSources_(){
  const sh = srcSheet_();
  if (sh.getLastRow() < 2) return [];
  const data = sh.getRange(1, 1, sh.getLastRow(), SRC_HEADERS.length).getDisplayValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    if (!data[i][0]) continue;
    const o = { row:i + 1 };
    SRC_HEADERS.forEach((h, c) => { o[h] = data[i][c]; });
    try { o.map = JSON.parse(o.map || '{}'); } catch (e) { o.map = {}; }
    out.push(o);
  }
  return out;
}
function publicSrc_(s){
  return { id:s.id, ten:s.ten, loai:s.loai, ref:s.ref, fileId:s.fileId, sheet:s.sheet,
    headerRow:+s.headerRow || 1, firstRow:+s.firstRow || '', lastRow:+s.lastRow || '', fillDown:String(s.fillDown) !== 'false',
    map:s.map, trangThai:s.trangThai, lanCuoi:s.lanCuoi, ketQua:s.ketQua };
}
function writeSource_(s){
  const sh = srcSheet_();
  const row = SRC_HEADERS.map(h => h === 'map' ? JSON.stringify(s.map || {}) : (s[h] == null ? '' : s[h]));
  if (s.row) sh.getRange(s.row, 1, 1, row.length).setValues([row]);
  else { sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]); }
}

/* ====================== API (Admin) ====================== */
function importListSources(token){
  requireAdmin_(token);
  return { fields:IMPORT_FIELDS, sources:readSources_().map(publicSrc_) };
}

/** Tải Excel lên: lưu bản gốc vào _NguonDuLieu và chuyển thành Google Sheets để đọc nhanh về sau */
function importUploadFile(token, file){
  requireAdmin_(token);
  if (!file || !file.dataBase64) throw new Error('Thiếu dữ liệu tệp.');
  if (!/\.xlsx?$/i.test(file.name || '')) throw new Error('Chỉ nhận tệp Excel (.xlsx, .xls).');
  const blob = Utilities.newBlob(Utilities.base64Decode(file.dataBase64), file.mimeType || XLSX_MIME_[0], file.name);
  const folder = sourceFolder_();
  const stored = folder.createFile(blob).setName(stamp_().replace(/[\/: ]/g, '') + '_' + file.name);
  const convId = convertXlsxToSheet_(blob, stored.getName() + ' (đã chuyển)', folder.getId());
  return { fileId:convId, name:file.name };
}

function importPreview(token, draft){
  requireAdmin_(token);
  const wb = openWorkbook_(draft);
  try {
    const tab = pickTab_(wb, draft.sheet);
    const values = wb.values(tab);
    const headerRow = Math.max(1, +draft.headerRow || 1);
    const hdr = values[headerRow - 1] || [];
    const width = Math.min(40, values.reduce((w, r) => Math.max(w, r.length), 0));
    const cols = []; for (let c = 0; c < width; c++) cols.push({ col:idxToCol_(c), text:cleanStr_(hdr[c]) });
    const out = {
      name: wb.name, sheets: wb.tabs.map(t => t.name), sheet: tab, totalRows: values.length, cols,
      sample: values.slice(Math.max(0, headerRow - 1), headerRow + 7).map(r => r.slice(0, width).map(cleanStr_))
    };
    const hasMap = draft.map && draft.map.maDA && draft.map.tenDA;
    if (hasMap) {
      const rec = collectRecords_(values, draft);
      const sum = applyRecords_(rec, draft.ten || 'xem trước', true);
      out.result = { projects:sum.projects, packages:sum.packages, warnings:rec.warnings, skipped:rec.skipped,
        rows: rec.projects.slice(0, 12).map(p => ({ maDA:p.maDA, tenDA:p.tenDA, folder:projectFolderName_(p.maDA, p.tenDA) })),
        pkgRows: rec.packages.slice(0, 12), totalProjects:rec.projects.length, totalPackages:rec.packages.length };
    }
    return out;
  } finally { wb.cleanup(); }
}

function validateSource_(s){
  if (!cleanStr_(s.ten)) throw new Error('Hãy đặt tên cho nguồn dữ liệu.');
  if (['gsheet', 'xlsx'].indexOf(s.loai) < 0) throw new Error('Loại nguồn không hợp lệ.');
  if (!s.fileId && !cleanStr_(s.ref)) throw new Error('Chưa có liên kết hoặc tệp nguồn.');
  if (!s.map || !cleanStr_(s.map.maDA) || !cleanStr_(s.map.tenDA)) throw new Error('Cần chỉ định vùng/ô cho Mã dự án và Tên dự án.');
  IMPORT_FIELDS.forEach(f => parseSpec_(s.map[f.key]));
}

function importSaveSource(token, src){
  requireAdmin_(token);
  validateSource_(src);
  return withLock_(() => {
    const cur = src.id ? readSources_().find(x => x.id === src.id) : null;
    const rec = {
      row: cur ? cur.row : 0, id: cur ? cur.id : 'S' + Utilities.getUuid().slice(0, 8),
      ten: cleanStr_(src.ten), loai: src.loai, ref: cleanStr_(src.ref), fileId: src.fileId || '',
      sheet: cleanStr_(src.sheet), headerRow: Math.max(1, +src.headerRow || 1),
      firstRow: +src.firstRow || '', lastRow: +src.lastRow || '', fillDown: src.fillDown === false ? 'false' : 'true',
      map: src.map, trangThai: cur ? cur.trangThai : 'Chưa chạy', lanCuoi: cur ? cur.lanCuoi : '', ketQua: cur ? cur.ketQua : ''
    };
    writeSource_(rec);
    return { id: rec.id };
  });
}

function importDeleteSource(token, id){
  requireAdmin_(token);
  return withLock_(() => {
    const cur = readSources_().find(x => x.id === id);
    if (!cur) throw new Error('Không tìm thấy nguồn dữ liệu.');
    srcSheet_().deleteRow(cur.row);   // chỉ xóa cấu hình; dữ liệu dự án đã nhập được giữ nguyên
    return { ok:true };
  });
}

function runSource_(cur){
  const wb = openWorkbook_(cur);
  try {
    const tab = pickTab_(wb, cur.sheet);
    const rec = collectRecords_(wb.values(tab), cur);
    const sum = applyRecords_(rec, cur.ten, false);
    const folders = syncFoldersFor_(rec.projects, sum.names);
    return { projects:sum.projects, packages:sum.packages, folders, warnings:rec.warnings, skipped:rec.skipped,
      samples:sum.samples, total:{ projects:rec.projects.length, packages:rec.packages.length }, at:stamp_() };
  } finally { wb.cleanup(); }
}

function runAndRecord_(cur){
  try {
    const res = runSource_(cur);
    cur.trangThai = 'OK'; cur.lanCuoi = res.at;
    cur.ketQua = JSON.stringify({ p:res.projects, g:res.packages, f:res.folders, w:res.warnings.length });
    writeSource_(cur);
    return res;
  } catch (e) {
    cur.trangThai = 'Lỗi: ' + e.message; cur.lanCuoi = stamp_(); writeSource_(cur);
    throw e;
  }
}

/** Bấm "Cập nhật dữ liệu" trên một nguồn */
function importRun(token, id){
  requireAdmin_(token);
  return withLock_(() => {
    const cur = readSources_().find(x => x.id === id);
    if (!cur) throw new Error('Không tìm thấy nguồn dữ liệu.');
    return runAndRecord_(cur);
  });
}

function importRunAll(token){
  requireAdmin_(token);
  return withLock_(() => {
    const list = readSources_().filter(s => s.trangThai !== 'Tắt');
    if (!list.length) throw new Error('Chưa có nguồn dữ liệu nào.');
    return list.map(s => {
      try { return { id:s.id, ten:s.ten, ok:true, res:runAndRecord_(s) }; }
      catch (e) { return { id:s.id, ten:s.ten, ok:false, message:e.message }; }
    });
  });
}
