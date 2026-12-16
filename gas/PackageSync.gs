/****************************************************
 * PackageSync.gs — Đồng bộ GÓI THẦU + NHÀ THẦU từ bảng "Quản lý dự án / công việc"
 * sang sheet GoiThau của PMS eSign.
 *
 * Nguồn (Google Sheets hoặc Excel) có 2 trang tính:
 *   "Gói thầu"  : Mã GT | Mã DA | Tên gói thầu | Loại GT | … | Ten_DA
 *   "Hợp đồng"  : Mã HĐ | Mã GT | Mã DA | Tên HĐ | … | Nhà thầu | Ngày ký | …
 * Quy tắc:
 *   - Mỗi gói thầu nguồn (Mã DA + Mã GT "GT001"…) được quy về MÃ GÓI của cổng: [Mã DA]-[LOẠI]
 *     (TVTK, TVTT, TCXD, TVGS, TVDT, BHCT, TDG, KT, KSDC, PM…) theo bảng PKG_RULES_ bên dưới.
 *   - Nhà thầu của gói = nhà thầu của hợp đồng (nếu có nhiều hợp đồng: lấy hợp đồng ký gần nhất).
 *   - Email + MSDN lấy từ danh bạ "TT Doanh nghiep" (khớp tên thông minh), hoặc giữ email đang có
 *     khi nhà thầu không đổi. Nhà thầu đổi mà không tìm được email → để trống và cảnh báo.
 *   - Chỉ THÊM / CẬP NHẬT, không bao giờ xóa dòng. Giá trị rỗng ở nguồn không ghi đè dữ liệu đang có.
 *   - Dự án nào có gói thầu mà chưa có dòng "Chủ đầu tư_02a" thì thêm (tùy chọn, mặc định bật).
 ****************************************************/

const PKG_CFG_SHEET = 'NguonGoiThau';
const PKG_CFG_HEADERS = ['ref','tabGT','tabHD','themCDT','lanCuoi','trangThai','ketQua'];

/** Thứ tự quan trọng: quy tắc đầu tiên khớp (so khớp trên tên gói đã bỏ dấu, viết thường) được chọn. */
const PKG_RULES_ = [
  { re:/khoan khao sat|khao sat dia chat/,        code:'KSDC', ten:'Khảo sát địa chất' },
  { re:/tham tra/,                                code:'TVTT', ten:'Tư vấn thẩm tra' },
  { re:/giam sat|tu van giam/,                  code:'TVGS', ten:'Tư vấn giám sát TCXD' },
  { re:/dau thau|hsmt|danh gia hsdt/,             code:'TVDT', ten:'Tư vấn đấu thầu' },
  { re:/khao sat|thiet ke|bckt|lap bao cao/,      code:'TVTK', ten:'Tư vấn thiết kế' },
  { re:/bao hiem/,                                code:'BHCT', ten:'Bảo hiểm công trình' },
  { re:/tham dinh gia/,                           code:'TDG',  ten:'Thẩm định giá thiết bị' },
  { re:/kiem toan/,                               code:'KT',   ten:'Kiểm toán' },
  { re:/phan mem/,                                code:'PM',   ten:'Phần mềm nội bộ' },
  { re:/thi cong|lap dat|xay dung|xay lap|^thiet bi$/, code:'TCXD', ten:'Thi công xây dựng + Thiết bị (nếu có)' }
];
const CDT_NAME_ = 'Chủ đầu tư_02a';

function pkgRuleFor_(tenGT){
  const n = normText_(tenGT);
  for (let i = 0; i < PKG_RULES_.length; i++) if (PKG_RULES_[i].re.test(n)) return PKG_RULES_[i];
  return null;
}

/* ---------------- cấu hình ---------------- */
function pkgCfgSheet_(){
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(PKG_CFG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PKG_CFG_SHEET);
    sh.getRange(1, 1, 1, PKG_CFG_HEADERS.length).setValues([PKG_CFG_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function pkgCfgRead_(){
  const sh = pkgCfgSheet_();
  const o = { ref:'', tabGT:'Gói thầu', tabHD:'Hợp đồng', themCDT:true, lanCuoi:'', trangThai:'', ketQua:'' };
  if (sh.getLastRow() >= 2) {
    const v = sh.getRange(2, 1, 1, PKG_CFG_HEADERS.length).getDisplayValues()[0];
    PKG_CFG_HEADERS.forEach((h, i) => { if (v[i] !== '') o[h] = v[i]; });
    o.themCDT = String(o.themCDT).toLowerCase() !== 'false';
  }
  return o;
}
function pkgCfgWrite_(o){
  const sh = pkgCfgSheet_();
  sh.getRange(2, 1, 1, PKG_CFG_HEADERS.length).setValues([PKG_CFG_HEADERS.map(h => o[h] == null ? '' : o[h])]);
}
function pkgCfgClean_(c){
  c = c || {};
  const ref = cleanStr_(c.ref);
  if (!ref) throw new Error('Hãy dán liên kết Google Sheets (hoặc Excel trên Drive) của bảng Quản lý dự án.');
  return { ref, tabGT:cleanStr_(c.tabGT) || 'Gói thầu', tabHD:cleanStr_(c.tabHD) || 'Hợp đồng',
    themCDT:!(c.themCDT === false || c.themCDT === 'false') };
}

/* ---------------- đọc nguồn ---------------- */
function pkgParseDate_(s){
  const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? (+m[3]) * 10000 + (+m[2]) * 100 + (+m[1]) : 0;
}
function pkgTable_(values, need, label){
  let hr = -1;
  for (let i = 0; i < Math.min(values.length, 10); i++) {
    const cols = need.map(n => _findCol_(values[i], n.aliases));
    if (cols.every((c, k) => c >= 0 || !need[k].required)) { hr = i; break; }
  }
  if (hr < 0) throw new Error('Trang "' + label + '" thiếu cột bắt buộc: ' + need.filter(n => n.required).map(n => n.name).join(', ') + '.');
  const idx = {}; need.forEach(n => { idx[n.key] = _findCol_(values[hr], n.aliases); });
  const rows = [];
  for (let i = hr + 1; i < values.length; i++) {
    const o = {}; need.forEach(n => { o[n.key] = idx[n.key] >= 0 ? cleanStr_(values[i][idx[n.key]]) : ''; });
    if (o.maDA) rows.push(o);
  }
  return rows;
}

/** Đọc nguồn và tính các gói thầu đích: [{maDA,tenDA,srcGT,tenSrc,code,tenGT,tenNhaThau,ngayKy}] */
function pkgReadSource_(cfg){
  const wb = openWorkbook_({ ref:cfg.ref });
  try {
    const gtv = wb.values(pickTab_(wb, cfg.tabGT)), hdv = wb.values(pickTab_(wb, cfg.tabHD));
    const gts = pkgTable_(gtv, [
      { key:'maGT', name:'Mã GT', aliases:['Mã GT','ma goi thau','maGT'], required:true },
      { key:'maDA', name:'Mã DA', aliases:['Mã DA','ma du an','maDA'], required:true },
      { key:'tenGT', name:'Tên gói thầu', aliases:['Tên gói thầu','ten goi thau','tenGT'], required:true },
      { key:'tenDA', name:'Ten_DA', aliases:['Ten_DA','Tên DA','Tên dự án','tenDA'] }
    ], cfg.tabGT);
    const hds = pkgTable_(hdv, [
      { key:'maGT', name:'Mã GT', aliases:['Mã GT','ma goi thau','maGT'], required:true },
      { key:'maDA', name:'Mã DA', aliases:['Mã DA','ma du an','maDA'], required:true },
      { key:'nhaThau', name:'Nhà thầu', aliases:['Nhà thầu','nha thau','ten nha thau'], required:true },
      { key:'ngayKy', name:'Ngày ký', aliases:['Ngày ký','ngay ky'] },
      { key:'tenHD', name:'Tên HĐ', aliases:['Tên HĐ','ten hop dong'] },
      { key:'maHD', name:'Mã HĐ', aliases:['Mã HĐ','ma hop dong'] }
    ], cfg.tabHD);
    return { gts, hds, name:wb.name };
  } finally { wb.cleanup(); }
}

function pkgBuildTargets_(src, warnings){
  // 1) quy mỗi gói thầu nguồn về mã loại; đảm bảo mã duy nhất trong từng dự án
  const used = new Map(), out = [], byGT = new Map(), byCode = new Map(), dupGT = new Set();
  src.gts.forEach(g => {
    const rule = pkgRuleFor_(g.tenGT);
    let code = rule ? rule.code : String(g.maGT || 'GT').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!rule) warnings.push('Gói "' + g.tenGT + '" (' + g.maDA + ') chưa có quy tắc loại gói — dùng mã ' + code + '. Thêm quy tắc trong PKG_RULES_ nếu cần.');
    const base = code; let n = 1;
    while (used.has(g.maDA + '|' + code)) { n++; code = base + n; }
    used.set(g.maDA + '|' + code, 1);
    const t = { maDA:g.maDA, tenDA:g.tenDA, srcGT:g.maGT, tenSrc:g.tenGT, code, baseCode:base, maGT:g.maDA + '-' + code,
      tenGT:rule ? rule.ten : g.tenGT, tenNhaThau:'', ngay:-1, nHD:0, rule:!!rule };
    out.push(t);
    const k = g.maDA + '|' + g.maGT;
    if (byGT.has(k)) dupGT.add(k); else byGT.set(k, t);
    if (!byCode.has(g.maDA + '|' + base)) byCode.set(g.maDA + '|' + base, t);
  });
  // 2) gắn hợp đồng: theo Mã GT (nếu duy nhất), nếu thiếu/không rõ thì theo loại suy ra từ Tên HĐ
  let unresolved = 0;
  src.hds.forEach(h => {
    if (!h.nhaThau) return;
    let t = null;
    const k = h.maDA + '|' + h.maGT;
    if (h.maGT && byGT.has(k) && !dupGT.has(k)) t = byGT.get(k);
    if (!t) { const r = pkgRuleFor_(h.tenHD); if (r) t = byCode.get(h.maDA + '|' + r.code) || null; }
    if (!t) { unresolved++; if (unresolved <= 15) warnings.push('Hợp đồng "' + (h.tenHD || h.maHD) + '" (DA ' + h.maDA + ') không gán được vào gói thầu nào — bỏ qua.'); return; }
    const d = pkgParseDate_(h.ngayKy); t.nHD++;
    if (d >= t.ngay) { t.ngay = d; t.tenNhaThau = h.nhaThau.replace(/^[\s:;,.\-]+/, ''); }
  });
  if (unresolved > 15) warnings.push('… và ' + (unresolved - 15) + ' hợp đồng khác không gán được.');
  out.forEach(t => { if (t.nHD > 1) warnings.push('Gói ' + t.maGT + ' có ' + t.nHD + ' hợp đồng — lấy hợp đồng ký gần nhất (' + t.tenNhaThau + ').'); });
  return out;
}

/* ---------------- tính và ghi ---------------- */
function pkgSyncCore_(cfg, dry){
  const src = pkgReadSource_(cfg);
  const warnings = [];
  const targets = pkgBuildTargets_(src, warnings);

  const ss = getSpreadsheet_();
  const shGT = ss.getSheetByName(CFG.SHEET_GT), shDA = ss.getSheetByName(CFG.SHEET_DA);
  if (!shGT) throw new Error('Thiếu sheet GoiThau.');
  const m = sheetModel_(shGT, [
    { key:'maDA',  aliases:['maDA','maduan','projectid','ma'], create:'maDA' },
    { key:'maGT',  aliases:['maGT','magoithau','packageid','magoi'], create:'maGT' },
    { key:'tenGT', aliases:['tenGT','tengoithau','packagename','tengoi'], create:'tenGT' },
    { key:'ntn',   aliases:['tenNhaThau','ten nha thau','contractor'], create:'tenNhaThau' },
    { key:'email', aliases:['emailNhaThau','email nha thau','contractoremail','email'], create:'emailNhaThau' },
    { key:'tenDA', aliases:['tenDA','tenduan','projectname'], create:'tenDA' },
    { key:'msdn',  aliases:['msdnNhaThau','msdn'], create:'msdnNhaThau' }
  ], dry);
  m.text = { maDA:1, maGT:1 };
  const cell = (r, k) => cleanStr_(m.rows[r][m.idx[k]]);

  // danh bạ nhà thầu (nếu mở được)
  let nt = null;
  try { nt = ntLoad_(); } catch (e) { warnings.push('Chưa đọc được danh bạ nhà thầu (' + e.message + ') — chỉ dùng email đang có.'); }
  const byKey = {}; if (nt) nt.list.forEach(o => { byKey[o.key] = o; });
  const dirCache = {};
  const dirFind = name => {
    if (!nt) return null;
    const k = nameKey_(name); if (k in dirCache) return dirCache[k];
    let hit = byKey[k] || null;
    if (!hit) {
      let b = null, b2 = 0;
      nt.list.forEach(o => { const s = nameScore_(name, o.ten); if (!b || s > b.s) { b2 = b ? b.s : 0; b = { o, s }; } else if (s > b2) b2 = s; });
      if (b && b.s >= 0.9 && b.s - b2 > 0.001) hit = b.o;
    }
    return (dirCache[k] = hit);
  };
  // email theo lịch sử: tên nhà thầu (chuẩn hóa) → email đã dùng nhiều nhất trong GoiThau
  const hist = {};
  for (let r = 0; r < m.rows.length; r++) {
    const n = cell(r, 'ntn'), e = cell(r, 'email'); if (!n || !e) continue;
    const k = nameKey_(n); (hist[k] = hist[k] || {})[e] = ((hist[k][e]) || 0) + 1;
  }
  const histEmail = name => { const h = hist[nameKey_(name)]; if (!h) return ''; return Object.keys(h).sort((a, b) => h[b] - h[a])[0]; };

  // chỉ mục dòng hiện có: theo (DA|maGT) và theo (DA|tên gói) cho các gói mã trống (maDA-)
  const byGT = new Map(), byName = new Map();
  for (let r = 0; r < m.rows.length; r++) {
    const da = cell(r, 'maDA'); if (!da) continue;
    if (byGT.has(da + '|' + cell(r, 'maGT')) && !/-$/.test(cell(r, 'maGT'))) warnings.push('Sheet GoiThau có 2 dòng trùng mã ' + cell(r, 'maGT') + ' — chỉ cập nhật dòng sau, hãy xóa dòng thừa.');
    byGT.set(da + '|' + cell(r, 'maGT'), r);
    const bare = /-$/.test(cell(r, 'maGT'));
    if (bare) byName.set(da + '|' + normText_(cell(r, 'tenGT')), r);
  }

  const sum = { added:0, updated:0, unchanged:0, cdt:0, noEmail:0, samples:[] };
  const note = s => { if (sum.samples.length < 60) sum.samples.push(s); };
  const noEmail = [];
  const touchedDA = new Set();

  targets.forEach(t => {
    touchedDA.add(t.maDA);
    let r = byGT.get(t.maDA + '|' + t.maGT);
    if (r === undefined && (t.code === 'KSDC')) r = byName.get(t.maDA + '|' + normText_(t.tenGT));
    const exist = r !== undefined && r >= 0;
    const oldName = exist ? cell(r, 'ntn') : '', oldEmail = exist ? cell(r, 'email') : '', oldMsdn = exist ? cell(r, 'msdn') : '';
    let ntn = oldName, email = oldEmail, msdn = oldMsdn, why = '';
    if (t.tenNhaThau) {
      const same = oldName && nameKey_(oldName) === nameKey_(t.tenNhaThau);
      const hit = dirFind(t.tenNhaThau);
      ntn = t.tenNhaThau;   // giữ đúng tên theo hợp đồng; chỉ lấy email/MSDN từ danh bạ
      if (same) { email = oldEmail || (hit && hit.email) || histEmail(t.tenNhaThau); msdn = oldMsdn || (hit ? hit.msdn : ''); }
      else if (oldName && oldEmail && nameScore_(oldName, t.tenNhaThau) >= 0.7) {
        // cùng một đơn vị, chỉ khác cách viết tên → giữ email/MSDN đang có
        email = (hit && hit.email) || oldEmail; msdn = (hit && hit.msdn) || oldMsdn;
      } else {
        email = (hit && hit.email) || histEmail(t.tenNhaThau) || '';
        msdn = hit ? hit.msdn : '';
        if (oldName && oldEmail && !email) why = 'Đổi nhà thầu "' + oldName + '" → "' + ntn + '" nhưng chưa có email — đã để trống.';
      }
      if (email) { const hk = nameKey_(ntn); (hist[hk] = hist[hk] || {})[email] = (hist[hk][email] || 0) + 1; }
      else noEmail.push(t.maGT + ' · ' + ntn);
    }
    if (why) warnings.push(t.maGT + ': ' + why);

    if (!exist) {
      const row = []; row[m.idx.maDA] = t.maDA; row[m.idx.maGT] = t.maGT; row[m.idx.tenGT] = t.tenGT; row[m.idx.ntn] = ntn;
      row[m.idx.email] = email; row[m.idx.tenDA] = t.tenDA; row[m.idx.msdn] = msdn;
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      m.appends.push(row); byGT.set(t.maDA + '|' + t.maGT, -1);
      sum.added++; note({ loai:'Gói mới', ma:t.maGT, ten:t.tenGT, nhaThau:ntn });
    } else {
      let ch = false;
      if (ntn && ntn !== oldName && setCell_(m, r, 'ntn', ntn)) ch = true;
      if (email !== oldEmail && setCell_(m, r, 'email', email)) ch = true;
      if (msdn && msdn !== oldMsdn && setCell_(m, r, 'msdn', msdn)) ch = true;
      if (t.tenDA && cell(r, 'tenDA') !== t.tenDA && setCell_(m, r, 'tenDA', t.tenDA)) ch = true;
      if (!cell(r, 'tenGT') && setCell_(m, r, 'tenGT', t.tenGT)) ch = true;
      if (ch) { sum.updated++; note({ loai:'Cập nhật', ma:t.maGT, ten:t.tenGT, nhaThau:ntn, cu:oldName && oldName !== ntn ? oldName : '' }); }
      else sum.unchanged++;
    }
  });

  // Chủ đầu tư cho dự án có gói thầu mà chưa có
  if (cfg.themCDT) {
    const cdtCount = {};
    for (let r = 0; r < m.rows.length; r++) if (/-$/.test(cell(r, 'maGT')) && normText_(cell(r, 'tenGT')) === normText_(CDT_NAME_)) {
      const k = cell(r, 'ntn') + '\u0001' + cell(r, 'email'); cdtCount[k] = (cdtCount[k] || 0) + 1;
    }
    const top = Object.keys(cdtCount).sort((a, b) => cdtCount[b] - cdtCount[a])[0];
    const [cn, ce] = top ? top.split('\u0001') : ['', ''];
    const tenOf = {}; targets.forEach(t => { if (t.tenDA) tenOf[t.maDA] = t.tenDA; });
    touchedDA.forEach(da => {
      if (byName.get(da + '|' + normText_(CDT_NAME_)) !== undefined) return;
      const row = []; row[m.idx.maDA] = da; row[m.idx.maGT] = da + '-'; row[m.idx.tenGT] = CDT_NAME_; row[m.idx.ntn] = cn; row[m.idx.email] = ce; row[m.idx.tenDA] = tenOf[da] || ''; row[m.idx.msdn] = '';
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      m.appends.push(row); sum.cdt++; note({ loai:'Thêm Chủ đầu tư', ma:da + '-', ten:CDT_NAME_, nhaThau:cn });
    });
  }

  // đảm bảo dự án tồn tại trong DuAn (không đổi tên dự án đã có)
  let newProjects = 0; const names = new Map();
  if (shDA) {
    const mDA = sheetModel_(shDA, [
      { key:'maDA', aliases:['maDA','maduan','projectid','ma'], create:'maDA' },
      { key:'tenDA', aliases:['tenDA','tenduan','projectname','ten'], create:'tenDA' },
      { key:'nguon', aliases:['nguon'], create:'nguon' },
      { key:'cap', aliases:['capNhat'], create:'capNhat' }
    ], dry);
    mDA.text = { maDA:1 };
    const have = new Set(mDA.rows.map(r => String(r[mDA.idx.maDA] || '').trim()));
    mDA.rows.forEach(r => names.set(String(r[mDA.idx.maDA] || '').trim(), String(r[mDA.idx.tenDA] || '').trim()));
    targets.forEach(t => { if (!names.get(t.maDA)) names.set(t.maDA, t.tenDA); });
    const seen = new Set();
    targets.forEach(t => {
      if (have.has(t.maDA) || seen.has(t.maDA)) return; seen.add(t.maDA);
      const row = []; row[mDA.idx.maDA] = t.maDA; row[mDA.idx.tenDA] = t.tenDA; row[mDA.idx.nguon] = 'Đồng bộ gói thầu'; row[mDA.idx.cap] = stamp_();
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      mDA.appends.push(row); newProjects++; note({ loai:'Dự án mới', ma:t.maDA, ten:t.tenDA });
    });
    if (!dry) flushModel_(mDA);
  }

  if (!dry) flushModel_(m);
  sum.noEmail = noEmail.length;
  return { nguon:src.name, packages:targets.length, projects:touchedDA.size, newProjects,
    added:sum.added, updated:sum.updated, unchanged:sum.unchanged, cdt:sum.cdt, noEmail:noEmail.slice(0, 40), noEmailCount:noEmail.length,
    warnings:warnings.slice(0, 40), samples:sum.samples,
    unmatchedRules:targets.filter(t => !t.rule).length, _touched:Array.from(touchedDA), _names:names };
}

/* ====================== API (Admin) ====================== */
function pkgSyncGet(token){
  requireAdmin_(token);
  const c = pkgCfgRead_();
  let kq = null; try { kq = c.ketQua ? JSON.parse(c.ketQua) : null; } catch (e) {}
  return { cfg:{ ref:c.ref, tabGT:c.tabGT, tabHD:c.tabHD, themCDT:c.themCDT }, lanCuoi:c.lanCuoi, trangThai:c.trangThai, ketQua:kq,
    rules:PKG_RULES_.map(r => ({ code:r.code, ten:r.ten })) };
}
function pkgSyncPreview(token, cfg){
  requireAdmin_(token);
  const r = pkgSyncCore_(pkgCfgClean_(cfg), true); delete r._touched; delete r._names; return r;
}
function pkgSyncSave(token, cfg){
  requireAdmin_(token);
  return withLock_(() => { const c = pkgCfgRead_(); Object.assign(c, pkgCfgClean_(cfg)); pkgCfgWrite_(c); return { ok:true }; });
}
/** Lưu cấu hình (nếu có) rồi đồng bộ thật; tạo thư mục Drive cho dự án mới. */
function pkgSyncRun(token, cfg){
  requireAdmin_(token);
  return withLock_(() => {
    const cur = pkgCfgRead_();
    const c = Object.assign({}, cur, cfg ? pkgCfgClean_(cfg) : pkgCfgClean_(cur));
    let res, err = '';
    try { res = pkgSyncCore_(c, false); } catch (e) { err = e.message; }
    c.lanCuoi = stamp_(); c.trangThai = err ? ('Lỗi: ' + err).slice(0, 200) : 'OK';
    c.ketQua = err ? '' : JSON.stringify({ a:res.added, u:res.updated, c:res.cdt, n:res.packages });
    pkgCfgWrite_(c);
    if (err) throw new Error(err);
    try {
      if (res.newProjects) {
        syncFoldersFor_(res._touched.map(maDA => ({ maDA })), res._names);
      }
    } catch (e) { res.warnings.push('Chưa tạo được thư mục Drive: ' + e.message); }
    delete res._touched; delete res._names;
    return res;
  });
}
