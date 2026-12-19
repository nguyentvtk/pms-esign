/****************************************************
 * ContractorService.gs — Danh bạ nhà thầu + gán nhà thầu cho gói thầu
 *
 * Danh bạ: bảng "TT Doanh nghiep" (CFG.NT_SHEET_ID) với các cột
 *   MSDN | Tên DN | Địa chỉ | Người đại diện | Điện thoại | Email | STK Bank | Trạng thái
 * Gói thầu (sheet GoiThau) dùng thêm cột msdnNhaThau để liên kết với danh bạ.
 * Tính năng "thông minh": ghép tên nhà thầu trong gói thầu với danh bạ (bỏ dấu, bỏ "Công ty TNHH…"),
 * gợi ý nhà thầu theo loại gói (TVTK, TVGS, TCXD…) và lịch sử gán, đồng bộ email hai chiều.
 ****************************************************/

const NT_STATUS_ON  = 'Hoạt động';
const NT_STATUS_OFF = 'Ngừng hoạt động';
const NT_COLS = [
  { key:'msdn',    aliases:['MSDN','ma so doanh nghiep','mst','ma so thue'], create:'MSDN' },
  { key:'ten',     aliases:['Ten DN','ten doanh nghiep','ten nha thau'],     create:'Tên DN' },
  { key:'diaChi',  aliases:['Dia chi'],                                       create:'Địa chỉ' },
  { key:'daiDien', aliases:['Nguoi dai dien','dai dien'],                     create:'Người đại diện' },
  { key:'sdt',     aliases:['Dien thoai','sdt','so dien thoai'],              create:'Điện thoại' },
  { key:'email',   aliases:['Email','mail'],                                  create:'Email' },
  { key:'stk',     aliases:['STK Bank','stk','so tai khoan'],                 create:'STK Bank' },
  { key:'status',  aliases:['Trang thai'],                                    create:'Trạng thái' }
];

/* ---------------- chuẩn hóa tên để so khớp ---------------- */
function normText_(s){
  return stripVi_(s).toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function nameKey_(s){ return normText_(s); }

const NAME_PHRASES_ = [/\bcong ty\b/g, /\bco phan\b/g, /\btrach nhiem huu han\b/g, /\bthuong mai\b/g, /\bdich vu\b/g, /\blien danh\b/g];
const NAME_STOP_ = { cty:1, tnhh:1, cp:1, mtv:1, tm:1, dv:1, ld:1, va:1, tong:1, chi:1, nhanh:1 };
function nameTokens_(s){
  let t = ' ' + normText_(s) + ' ';
  NAME_PHRASES_.forEach(rx => { t = t.replace(rx, ' '); });
  const set = {}; t.split(' ').forEach(w => { if (w && !NAME_STOP_[w]) set[w] = 1; });
  return Object.keys(set);
}
function isJV_(s){ return /^\s*(ld|lien danh)\b/.test(normText_(s)); }
/** Điểm giống nhau 0..1 giữa hai tên doanh nghiệp */
function nameScore_(a, b){
  const na = normText_(a), nb = normText_(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = nameTokens_(a), tb = nameTokens_(b);
  if (!ta.length || !tb.length) return 0;
  let inter = 0; ta.forEach(w => { if (tb.indexOf(w) >= 0) inter++; });
  const small = Math.min(ta.length, tb.length), uni = ta.length + tb.length - inter;
  const jac = inter / uni, cont = inter / small;
  let s = small >= 2 ? (jac * 0.5 + cont * 0.5) : jac * 0.8;
  if (isJV_(a) !== isJV_(b)) s *= 0.8;
  return s;
}

/* ---------------- danh bạ nhà thầu ---------------- */
function ntSheet_(){
  let ss;
  try { ss = SpreadsheetApp.openById(CFG.NT_SHEET_ID); }
  catch (e) { throw new Error('Không mở được bảng "TT Doanh nghiep". Hãy chia sẻ quyền chỉnh sửa cho tài khoản ' + ownerEmail_() + '.'); }
  return ss.getSheetByName(CFG.NT_SHEET_NAME) || ss.getSheets()[0];
}

function ntLoad_(){
  const sh = ntSheet_();
  const data = sh.getLastRow() ? sh.getDataRange().getDisplayValues() : [[]];
  const hdr = data[0] || [];
  const idx = {}; NT_COLS.forEach(c => { idx[c.key] = _findCol_(hdr, [c.create].concat(c.aliases)); });
  if (idx.ten < 0) throw new Error('Bảng nhà thầu thiếu cột "Tên DN".');
  const list = [], seen = {}; let dup = 0;
  for (let i = 1; i < data.length; i++) {
    const g = k => idx[k] >= 0 ? cleanStr_(data[i][idx[k]]) : '';
    const ten = g('ten'); if (!ten) continue;
    const key = nameKey_(ten);
    if (seen[key]) { dup++; continue; }
    const o = { row:i + 1, key, msdn:g('msdn'), ten, diaChi:g('diaChi'), daiDien:g('daiDien'), sdt:g('sdt'),
      email:g('email'), stk:g('stk'), status:g('status') || NT_STATUS_ON, jv:isJV_(ten) };
    o.active = o.status !== NT_STATUS_OFF;
    seen[key] = o; list.push(o);
  }
  return { sh, hdr, idx, list, dup };
}

function gtLoad_(){
  const sh = getSpreadsheet_().getSheetByName(CFG.SHEET_GT);
  if (!sh) throw new Error('Không tìm thấy sheet ' + CFG.SHEET_GT);
  const m = sheetModel_(sh, [
    { key:'maDA',  aliases:['maDA','maduan','projectid','ma'], create:'maDA' },
    { key:'maGT',  aliases:['maGT','magoithau','packageid','magoi'], create:'maGT' },
    { key:'tenGT', aliases:['tenGT','tengoithau','packagename','tengoi'], create:'tenGT' },
    { key:'ntn',   aliases:['tenNhaThau','ten nha thau','contractor'], create:'tenNhaThau' },
    { key:'email', aliases:['emailNhaThau','email nha thau','contractoremail','email'], create:'emailNhaThau' },
    { key:'tenDA', aliases:['tenDA','tenduan','projectname'], create:'tenDA' },
    { key:'msdn',  aliases:['msdnNhaThau','msdn'], create:'msdnNhaThau' }
  ], false);
  const g = (r, k) => cleanStr_(m.rows[r][m.idx[k]]);
  m.get = g;
  return m;
}

function pkgType_(maGT){
  const s = String(maGT || ''); const i = s.lastIndexOf('-');
  const t = i >= 0 ? s.slice(i + 1).trim().toUpperCase() : '';
  return t || 'CDT';
}

function validEmails_(v){
  const bad = []; const ok = parseEmails_(v, bad, '');
  if (bad.length) throw new Error(bad[0]);
  return ok;
}

/** Danh sách nhà thầu kèm số gói thầu đang tham gia */
function ntList(token){
  requireAdmin_(token);
  const nt = ntLoad_(); const gt = gtLoad_();
  const usage = {};
  for (let r = 0; r < gt.rows.length; r++) {
    const k = nameKey_(gt.get(r, 'ntn')); if (k) usage[k] = (usage[k] || 0) + 1;
  }
  return {
    items: nt.list.map(o => ({ row:o.row, key:o.key, msdn:o.msdn, ten:o.ten, diaChi:o.diaChi, daiDien:o.daiDien,
      sdt:o.sdt, email:o.email, stk:o.stk, status:o.status, active:o.active, jv:o.jv, packages:usage[o.key] || 0 })),
    duplicates: nt.dup
  };
}

function ntSave(token, o){
  requireAdmin_(token);
  const ten = cleanStr_(o && o.ten);
  if (!ten) throw new Error('Tên doanh nghiệp không được để trống.');
  const email = validEmails_(o.email);
  const sdt = cleanStr_(o.sdt);
  if (sdt && !/^[0-9+().\s-]{8,20}$/.test(sdt)) throw new Error('Số điện thoại không hợp lệ.');
  return withLock_(() => {
    const nt = ntLoad_();
    const key = nameKey_(ten);
    const clash = nt.list.find(x => x.key === key && x.row !== +o.row);
    if (clash) throw new Error('Đã có nhà thầu cùng tên trong danh bạ (dòng ' + clash.row + ').');
    const old = o.row ? nt.list.find(x => x.row === +o.row) : null;
    if (o.row && !old) throw new Error('Không tìm thấy nhà thầu cần sửa.');
    const vals = { msdn:cleanStr_(o.msdn), ten, diaChi:cleanStr_(o.diaChi), daiDien:cleanStr_(o.daiDien), sdt,
      email, stk:cleanStr_(o.stk), status: o.status === NT_STATUS_OFF ? NT_STATUS_OFF : NT_STATUS_ON };
    const hdr = nt.hdr.slice(), idx = Object.assign({}, nt.idx);
    NT_COLS.forEach(c => {
      if (idx[c.key] < 0) { idx[c.key] = hdr.length; hdr.push(c.create); nt.sh.getRange(1, idx[c.key] + 1).setValue(c.create); }
    });
    const row = old ? old.row : Math.max(nt.sh.getLastRow(), 1) + 1;
    NT_COLS.forEach(c => {
      const cell = nt.sh.getRange(row, idx[c.key] + 1);
      if (c.key === 'msdn' || c.key === 'stk' || c.key === 'sdt') cell.setNumberFormat('@');
      cell.setValue(vals[c.key]);
    });
    // đổi tên → cập nhật các gói thầu đang dùng tên cũ
    let renamed = 0;
    if (old && old.key !== key) {
      const gt = gtLoad_();
      for (let r = 0; r < gt.rows.length; r++) {
        if (nameKey_(gt.get(r, 'ntn')) === old.key) { setCell_(gt, r, 'ntn', ten); renamed++; }
      }
      flushModel_(gt);
    }
    return { row, renamedPackages:renamed };
  });
}

function ntSetStatus(token, row, status){
  requireAdmin_(token);
  return withLock_(() => {
    const nt = ntLoad_();
    const o = nt.list.find(x => x.row === +row);
    if (!o) throw new Error('Không tìm thấy nhà thầu.');
    if (nt.idx.status < 0) { nt.sh.getRange(1, nt.hdr.length + 1).setValue('Trạng thái'); nt.idx.status = nt.hdr.length; }
    nt.sh.getRange(o.row, nt.idx.status + 1).setValue(status === NT_STATUS_OFF ? NT_STATUS_OFF : NT_STATUS_ON);
    return { ok:true };
  });
}

/* ---------------- tổng quan dự án – gói thầu – nhà thầu ---------------- */
function gtOverview(token){
  requireAdmin_(token);
  const ss = getSpreadsheet_();
  const gt = gtLoad_();
  const shDA = ss.getSheetByName(CFG.SHEET_DA);
  const dDA = shDA.getDataRange().getValues(); const hDA = dDA.shift() || [];
  const ca = _findCol_(hDA, ['maDA','maduan','projectid','ma']), cb = _findCol_(hDA, ['tenDA','tenduan','projectname','ten']);
  const cc = _findCol_(hDA, ['nguon']);
  let nt = { list:[] }; let ntError = '';
  try { nt = ntLoad_(); } catch (e) { ntError = e.message; }
  const byKey = {}; nt.list.forEach(o => { byKey[o.key] = o; });

  // số tài liệu đã nộp theo gói thầu
  const files = {};
  const shTL = ss.getSheetByName(CFG.SHEET_TL);
  if (shTL && shTL.getLastRow() > 1) {
    shTL.getRange(2, 1, shTL.getLastRow() - 1, 5).getDisplayValues().forEach(r => {
      const k = String(r[1]).trim() + '|' + String(r[2]).trim(); if (!r[1]) return;
      const f = files[k] || (files[k] = { n:0 }); f.n++; f.last = { time:r[0], name:r[3], url:r[4] };
    });
  }
  const projects = new Map();
  dDA.forEach(r => {
    const id = String(r[ca] || '').trim(); if (!id) return;
    const name = String(r[cb] || '').trim();
    projects.set(id, { maDA:id, tenDA:name, nguon:cc >= 0 ? String(r[cc] || '') : '', folder:projectFolderName_(id, name), packages:[], files:0 });
  });
  const st = { projects:0, packages:0, noContractor:0, noEmail:0, unlinked:0, files:0 };
  for (let r = 0; r < gt.rows.length; r++) {
    const maDA = gt.get(r, 'maDA'), maGT = gt.get(r, 'maGT'); if (!maDA) continue;
    const p = projects.get(maDA) || (projects.set(maDA, { maDA, tenDA:gt.get(r, 'tenDA'), folder:projectFolderName_(maDA, gt.get(r, 'tenDA')), packages:[], files:0, nguon:'' }), projects.get(maDA));
    const ten = gt.get(r, 'ntn'), email = gt.get(r, 'email');
    const f = files[maDA + '|' + maGT] || { n:0 };
    const dir = byKey[nameKey_(ten)];
    p.packages.push({ maGT, tenGT:gt.get(r, 'tenGT'), type:pkgType_(maGT), tenNhaThau:ten, email, msdn:gt.get(r, 'msdn'),
      linked: !!dir, ntKey: dir ? dir.key : '', files:f.n, last:f.last || null });
    p.files += f.n;
    st.packages++; st.files += f.n;
    if (!ten) st.noContractor++; else if (!dir) st.unlinked++;
    if (!email) st.noEmail++;
  }
  const list = Array.from(projects.values());
  st.projects = list.length;
  return { projects:list, stats:st, ntError, ntCount:nt.list.length };
}

/* ---------------- gợi ý nhà thầu cho một gói thầu ---------------- */
const TYPE_HINTS_ = {
  TVTK:['thiet ke','tkxd','kstk','tvtk','kien truc','tu van'],
  TVTT:['tham tra','kiem dinh','giam dinh','tu van','tvxd'],
  TVGS:['giam sat','tu van','tvxd','kiem dinh'],
  TCXD:['xay dung','xd','cong trinh','cau duong'],
  TVDT:['dau thau','tham dinh gia','tu van'],
  CDT:['ban qlda','ban quan ly','uy ban']
};

function gtSuggest(token, maDA, maGT, q){
  requireAdmin_(token);
  const nt = ntLoad_(), gt = gtLoad_();
  const type = pkgType_(maGT);
  const hist = {};
  for (let r = 0; r < gt.rows.length; r++) {
    if (pkgType_(gt.get(r, 'maGT')) !== type) continue;
    const k = nameKey_(gt.get(r, 'ntn')); if (k) hist[k] = (hist[k] || 0) + 1;
  }
  const query = normText_(q);
  const hints = TYPE_HINTS_[type] || [];
  const out = [];
  nt.list.forEach(o => {
    if (!o.active) return;
    const nn = normText_(o.ten);
    if (query && nn.indexOf(query) < 0 && normText_(o.msdn).indexOf(query) < 0 && nameScore_(q, o.ten) < 0.5) return;
    let score = 0; const why = [];
    const h = hist[o.key] || 0;
    if (h) { score += 3 * Math.log(1 + h); why.push('đã nhận ' + h + ' gói loại ' + type); }
    const hit = hints.filter(w => nn.indexOf(w) >= 0).length;
    if (hit) { score += 2 * hit; why.push('ngành nghề phù hợp'); }
    if (query) score += 5 * nameScore_(q, o.ten);
    if (o.jv) score -= 0.5;
    if (!o.email) score -= 0.2;
    out.push({ key:o.key, ten:o.ten, msdn:o.msdn, email:o.email, jv:o.jv, score, why:why.join(' · ') });
  });
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 12);
}

/** Gán (hoặc gỡ) nhà thầu cho một gói thầu */
function gtAssign(token, maDA, maGT, ntKey, email, saveToDir){
  requireAdmin_(token);
  return withLock_(() => {
    const gt = gtLoad_();
    let row = -1;
    for (let r = 0; r < gt.rows.length; r++) if (gt.get(r, 'maDA') === String(maDA).trim() && gt.get(r, 'maGT') === String(maGT).trim()) { row = r; break; }
    if (row < 0) throw new Error('Không tìm thấy gói thầu.');
    if (!ntKey) {
      setCell_(gt, row, 'ntn', ''); setCell_(gt, row, 'msdn', ''); setCell_(gt, row, 'email', '');
      flushModel_(gt); return { ok:true, cleared:true };
    }
    const nt = ntLoad_();
    const dir = nt.list.find(x => x.key === ntKey);
    if (!dir) throw new Error('Nhà thầu không còn trong danh bạ.');
    const em = email !== undefined && email !== null && String(email).trim() !== '' ? validEmails_(email) : (dir.email || gt.get(row, 'email'));
    setCell_(gt, row, 'ntn', dir.ten); setCell_(gt, row, 'msdn', dir.msdn); setCell_(gt, row, 'email', em);
    flushModel_(gt);
    if (saveToDir && em && !dir.email && nt.idx.email >= 0) nt.sh.getRange(dir.row, nt.idx.email + 1).setValue(em);
    return { ok:true, ten:dir.ten, email:em };
  });
}

/* ---------------- ghép thông minh ---------------- */
function gtSmartMatch(token){
  requireAdmin_(token);
  const nt = ntLoad_(), gt = gtLoad_();
  const byKey = {}; nt.list.forEach(o => { byKey[o.key] = o; });
  const cache = {};
  const best = name => {
    const k = nameKey_(name); if (cache[k]) return cache[k];
    let b = null, b2 = 0;
    nt.list.forEach(o => {
      const s = nameScore_(name, o.ten);
      if (!b || s > b.s) { b2 = b ? b.s : 0; b = { o, s }; } else if (s > b2) b2 = s;
    });
    return (cache[k] = b ? { o:b.o, s:b.s, tie:b2 >= b.s - 0.001 && b.s < 1 } : null);
  };
  const links = [], emailsByNt = {}, unmatched = {};
  let noContractor = 0, noEmail = 0, consistent = 0;
  for (let r = 0; r < gt.rows.length; r++) {
    const maDA = gt.get(r, 'maDA'), maGT = gt.get(r, 'maGT'); if (!maDA) continue;
    const ten = gt.get(r, 'ntn'), email = gt.get(r, 'email'), msdn = gt.get(r, 'msdn');
    if (!email) noEmail++;
    if (!ten) { noContractor++; continue; }
    const exact = byKey[nameKey_(ten)];
    if (exact) {
      consistent++;
      if (email && !exact.email) (emailsByNt[exact.key] = emailsByNt[exact.key] || {})[email] = (emailsByNt[exact.key][email] || 0) + 1;
      if (msdn !== exact.msdn || (!email && exact.email)) {
        links.push({ maDA, maGT, tenGT:gt.get(r, 'tenGT'), tenDA:gt.get(r, 'tenDA'), current:{ ten, email, msdn }, match:exact, score:1, level:'cao',
          setEmail: !email && exact.email ? exact.email : '', conflict:false, same:true });
      }
      continue;
    }
    const b = best(ten);
    if (!b || b.s < 0.7) { unmatched[ten] = (unmatched[ten] || 0) + 1; continue; }
    const conflict = !!(email && b.o.email && _emailsOfCell_(email).join() !== _emailsOfCell_(b.o.email).join());
    links.push({ maDA, maGT, tenGT:gt.get(r, 'tenGT'), tenDA:gt.get(r, 'tenDA'), current:{ ten, email, msdn },
      match:b.o, score:Math.round(b.s * 100) / 100, level:(b.s >= 0.9 && !b.tie) ? 'cao' : 'trung bình',
      setEmail: !email && b.o.email ? b.o.email : '', conflict, same:false });
    if (email && !b.o.email && b.s >= 0.9) (emailsByNt[b.o.key] = emailsByNt[b.o.key] || {})[email] = (emailsByNt[b.o.key][email] || 0) + 1;
  }
  const dirEmails = Object.keys(emailsByNt).map(k => {
    const counts = emailsByNt[k]; const em = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    return { key:k, ten:byKey[k].ten, email:em };
  });
  return {
    links: links.map(l => ({ maDA:l.maDA, maGT:l.maGT, tenGT:l.tenGT, tenDA:l.tenDA, current:l.current, score:l.score, level:l.level,
      setEmail:l.setEmail, conflict:l.conflict, same:l.same, ntKey:l.match.key, ntTen:l.match.ten, ntMsdn:l.match.msdn, ntEmail:l.match.email })),
    dirEmails,
    unmatched: Object.keys(unmatched).map(n => ({ ten:n, packages:unmatched[n] })),
    summary: { noContractor, noEmail, consistent, duplicatesInDirectory:nt.dup, ntCount:nt.list.length }
  };
}

/** Áp dụng các đề xuất đã chọn. Server tính lại từ danh bạ nên không tin dữ liệu client gửi lên. */
function gtSmartApply(token, payload){
  requireAdmin_(token);
  return withLock_(() => {
    const nt = ntLoad_(), gt = gtLoad_();
    const byKey = {}; nt.list.forEach(o => { byKey[o.key] = o; });
    const rowOf = {};
    for (let r = 0; r < gt.rows.length; r++) rowOf[gt.get(r, 'maDA') + '|' + gt.get(r, 'maGT')] = r;
    let linked = 0, emails = 0;
    ((payload && payload.links) || []).forEach(x => {
      const r = rowOf[String(x.maDA).trim() + '|' + String(x.maGT).trim()], dir = byKey[x.ntKey];
      if (r === undefined || !dir) return;
      let ch = setCell_(gt, r, 'ntn', dir.ten);
      ch = setCell_(gt, r, 'msdn', dir.msdn) || ch;
      if (x.useDirEmail && dir.email && (!gt.get(r, 'email') || x.overrideEmail)) ch = setCell_(gt, r, 'email', dir.email) || ch;
      if (ch) linked++;
    });
    flushModel_(gt);
    ((payload && payload.emails) || []).forEach(x => {
      const dir = byKey[x.key]; if (!dir || dir.email || nt.idx.email < 0) return;
      const em = parseEmails_(x.email, null, ''); if (!em) return;
      nt.sh.getRange(dir.row, nt.idx.email + 1).setValue(em); emails++;
    });
    return { linked, emails };
  });
}

/* ---------------- đồng bộ email theo MSDN ---------------- */
/** Chuẩn hóa MSDN để so khớp: bỏ ký tự lạ, bỏ số 0 đầu (Sheets hay làm mất), tách hậu tố chi nhánh "-050". */
function msdnKey_(s){
  const t = String(s || '').replace(/[^0-9-]/g, '');
  const p = t.split('-');
  const base = (p[0] || '').replace(/^0+/, '');
  return { base:base, full: base + (p[1] ? '-' + p[1] : '') };
}

/**
 * Đồng bộ email nhà thầu giữa GoiThau và danh bạ "TT Doanh nghiep" theo MSDN.
 * opts.mode: 'toGT' (danh bạ → GoiThau, mặc định), 'toDir' (GoiThau → danh bạ), 'both'
 * opts.override: true thì ghi đè email đã có (mặc định chỉ điền ô trống)
 * opts.dry: true thì chỉ xem trước, không ghi
 */
function gtSyncEmails(token, opts){
  requireAdmin_(token);
  opts = opts || {};
  const mode = opts.mode || 'toGT', override = !!opts.override, dry = !!opts.dry;
  return withLock_(() => {
    const nt = ntLoad_(), gt = gtLoad_();
    if (nt.idx.email < 0 && mode !== 'toGT') throw new Error('Danh bạ chưa có cột Email.');
    // chỉ mục danh bạ: MSDN đầy đủ (kể cả chi nhánh) rồi đến MSDN gốc
    const byFull = {}, byBase = {};
    nt.list.forEach(o => {
      if (!o.msdn) return; const k = msdnKey_(o.msdn); if (!k.base) return;
      if (!byFull[k.full]) byFull[k.full] = o;
      if (!byBase[k.base]) byBase[k.base] = [];
      byBase[k.base].push(o);
    });
    const find = msdn => {
      const k = msdnKey_(msdn); if (!k.base) return null;
      if (byFull[k.full]) return byFull[k.full];
      const L = byBase[k.base]; return L && L.length === 1 ? L[0] : null;   // nhiều chi nhánh mà không rõ thì bỏ qua
    };
    const out = { toGT:0, toDir:0, same:0, noMsdn:0, noMatch:0, noEmail:0, conflicts:[], samples:[] };
    const note = s => { if (out.samples.length < 40) out.samples.push(s); };
    const dirNew = {};   // dòng danh bạ → email mới (ghi 1 lần)
    for (let r = 0; r < gt.rows.length; r++) {
      const msdn = gt.get(r, 'msdn'), ten = gt.get(r, 'ntn'), gem = gt.get(r, 'email');
      if (!msdn) { if (ten) out.noMsdn++; continue; }
      const d = find(msdn);
      if (!d) { out.noMatch++; continue; }
      const dem = d.email;
      if (dem && gem && String(dem).toLowerCase() === String(gem).toLowerCase()) { out.same++; continue; }
      if ((mode === 'toGT' || mode === 'both') && dem && (!gem || override)) {
        if (gem && gem !== dem) out.conflicts.push({ msdn, ten:d.ten, cu:gem, moi:dem });
        if (!dry) setCell_(gt, r, 'email', dem);
        out.toGT++; note({ chieu:'Danh bạ → GoiThau', ma:gt.get(r, 'maGT'), nhaThau:d.ten, email:dem });
      } else if ((mode === 'toDir' || mode === 'both') && gem && (!dem || override) && nt.idx.email >= 0) {
        if (!dirNew[d.row]) { dirNew[d.row] = { email:gem, ten:d.ten }; out.toDir++; note({ chieu:'GoiThau → Danh bạ', ma:gt.get(r, 'maGT'), nhaThau:d.ten, email:gem }); }
      } else if (!dem && !gem) out.noEmail++;
    }
    if (!dry) {
      flushModel_(gt);
      Object.keys(dirNew).forEach(row => nt.sh.getRange(Number(row), nt.idx.email + 1).setValue(dirNew[row].email));
    }
    out.dry = dry;
    return out;
  });
}
