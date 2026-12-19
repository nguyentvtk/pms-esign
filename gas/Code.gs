/****************************************************
 * PMS eSign — Quản lý và Xác thực tài liệu ký số
 * Tác giả: ThS.KS Nguyễn Ngọc Nguyên
 * Phiên bản nâng cấp tuân thủ Nghị định 23/2025 VÀ Thông tư 15/2025
 *
 * Các tệp backend:
 *   Code.gs               — lõi: đăng nhập, danh mục, nộp hồ sơ, thư mục dự án
 *   ImportService.gs      — nhập / cập nhật danh sách dự án từ Google Sheets, Excel
 *   ContractorService.gs  — danh bạ nhà thầu + gán nhà thầu cho gói thầu (ghép thông minh)
 ****************************************************/

const CFG = {
  SHEET_ID      : '1mrm0_z0hFFlKAKu3ST--rTu5rNIp6HvkU85g0u1T2Fg',
  SHEET_TL      : 'TaiLieuKySo',
  SHEET_USERS   : 'NguoiDung',   // B: email, D: role
  SHEET_DA      : 'DuAn',        // A: maDA | B: tenDA | C: nguon | D: capNhat
  SHEET_GT      : 'GoiThau',     // A: maDA | B: maGT | C: tenGT | D: tenNhaThau | E: emailNhaThau | F: tenDA | G: msdnNhaThau
  SHEET_SRC     : 'NguonDuLieu', // cấu hình các nguồn nhập danh sách dự án (tự tạo)
  DRIVE_FOLDER_ID : '17FtwFFZrHtXV5h60wvy7F4o5Hab7NnyG',   // thư mục "Data" — nơi lưu tài liệu nhà thầu gửi lên
  SRC_FOLDER_NAME : '_NguonDuLieu', // thư mục chứa file Excel nguồn (nằm trong thư mục gốc)

  // Danh bạ nhà thầu (bảng "TT Doanh nghiep")
  NT_SHEET_ID   : '1nDHx33f0Bf7YEqk9mhAID4phUea5w89UDknU_PV4YjA',
  NT_SHEET_NAME : 'Sheet1'
};

/**
 * Bí mật KHÔNG viết trong mã. Đặt tại: Project Settings → Script Properties
 *   TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_THREAD_ID, VERIFY_TOKEN
 * VERIFY_TOKEN phải trùng biến môi trường VERIFY_TOKEN của dự án Vercel (cổng /api/verify).
 */
function prop_(key){ return PropertiesService.getScriptProperties().getProperty(key) || ''; }

const TELEGRAM = {
  get TOKEN(){     return prop_('TELEGRAM_TOKEN'); },
  get CHAT_ID(){   return prop_('TELEGRAM_CHAT_ID'); },
  get THREAD_ID(){ return prop_('TELEGRAM_THREAD_ID'); }
};

// Cổng kiểm tra chữ ký số (Vercel Cryptographic Backend)
const VERIFY_GATEWAY = {
  API_URL : 'https://pms-esign.vercel.app/api/verify',
  SP_ID   : 'pms_esign_commune',
  get TOKEN(){ return prop_('VERIFY_TOKEN'); }
};

// Các hành động cho phép gọi qua doPost (giao diện đặt trên Vercel). Luôn có token ở đối số đầu.
const API_ACTIONS = [
  'login', 'listProjects', 'listPackages', 'saveSignedOnly', 'changePin',
  // nhập danh sách dự án
  'importListSources', 'importUploadFile', 'importPreview', 'importSaveSource',
  'importDeleteSource', 'importRun', 'importRunAll', 'syncFolders',
  // nhà thầu & gói thầu
  'ntList', 'ntSave', 'ntSetStatus',
  'gtOverview', 'gtSuggest', 'gtAssign', 'gtSmartMatch', 'gtSmartApply', 'gtSyncEmails',
  // đồng bộ gói thầu từ bảng Quản lý dự án
  'pkgSyncGet', 'pkgSyncPreview', 'pkgSyncSave', 'pkgSyncRun'
];

/* ====================== HTML boot ====================== */
function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('PMS eSign — Cổng nộp hồ sơ ký số')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(name){ return HtmlService.createHtmlOutputFromFile(name).getContent(); }

function doOptions(e) {
  return ContentService.createTextOutput('').setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let res;
  try {
    let rawJson = '';
    const ct = (e.postData && e.postData.type) ? e.postData.type.toLowerCase() : '';
    if (ct.indexOf('application/x-www-form-urlencoded') >= 0) {
      const p = (e.parameter && e.parameter.payload) || '{}';
      // e.parameter đã được giải mã; chỉ giải mã lần nữa nếu client mã hóa kép
      try { JSON.parse(p); rawJson = p; }
      catch (_) { rawJson = decodeURIComponent(p); }
    } else {
      rawJson = (e.postData && e.postData.contents) || '{}';
    }

    const params = JSON.parse(rawJson);
    const action = params.action;
    const args   = params.args || [];
    if (API_ACTIONS.indexOf(action) === -1) throw new Error('Hành động không hợp lệ: ' + action);
    const result = globalThis[action].apply(null, args);
    res = { ok: true, data: result };
  } catch (err) {
    res = { ok: false, message: err.message };
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

/* ====================== Spreadsheet & Drive ====================== */
function getSpreadsheet_(){
  try { return SpreadsheetApp.openById(CFG.SHEET_ID); }
  catch(e){ throw new Error('Không thể mở Spreadsheet. Chi tiết: '+e); }
}

function ensureFolder_(parent, name){
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function getRoot_(){ return DriveApp.getFolderById(CFG.DRIVE_FOLDER_ID); }

/** Bỏ dấu tiếng Việt (kể cả đ/Đ) */
function stripVi_(s){
  return String(s == null ? '' : s).normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

/**
 * Tên dự án → không dấu, các từ nối bằng '_'.
 * "Đường THU.01" → "Duong_THU_01";  "Trường Tiểu học Tân Hưng" → "Truong_Tieu_hoc_Tan_Hung"
 */
function slugifyName_(str, maxLen){
  const words = stripVi_(str).replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let out = words.join('_');
  const lim = maxLen || 100;
  if (out.length > lim) {
    out = out.slice(0, lim);
    const cut = out.lastIndexOf('_');
    if (cut > 20) out = out.slice(0, cut);
  }
  return out;
}

/** Quy cách thư mục: [Mã dự án]-[Ten_du_an] */
function projectFolderName_(maDA, tenDA){
  const code = String(maDA || '').trim();
  const slug = slugifyName_(tenDA);
  return slug ? code + '-' + slug : code;
}

/** Lập chỉ mục các thư mục dự án trong thư mục gốc (đọc 1 lần, dùng cho cả đợt nhập) */
function folderIndex_(){
  const list = [];
  const it = getRoot_().getFolders();
  while (it.hasNext()) { const f = it.next(); list.push({ name: f.getName(), folder: f }); }
  return list;
}

/**
 * Tìm thư mục theo mã dự án (tên bắt đầu bằng "maDA-"); chưa có thì tạo; sai quy cách thì đổi tên.
 * Đổi tên không làm đổi ID/đường dẫn nên các liên kết file đã lưu vẫn dùng được.
 */
function ensureProjectFolder_(maDA, tenDA, index){
  const code = String(maDA || '').trim();
  if (!code) throw new Error('Thiếu mã dự án.');
  const list = index || folderIndex_();
  const want = projectFolderName_(code, tenDA);
  let hit = list.find(x => x.name === want) ||
            list.find(x => x.name.indexOf(code + '-') === 0 || x.name === code);
  if (hit) {
    if (hit.name !== want) { hit.folder.setName(want); hit.name = want; return { folder: hit.folder, action: 'renamed', name: want }; }
    return { folder: hit.folder, action: 'ok', name: want };
  }
  const nf = getRoot_().createFolder(want);
  list.push({ name: want, folder: nf });
  return { folder: nf, action: 'created', name: want };
}

function getOrCreateProjectFolder_(maDA, tenDA){ return ensureProjectFolder_(maDA, tenDA).folder; }

function uniqueFileName_(folder, baseName){
  const dotIdx = baseName.lastIndexOf('.');
  const ext  = dotIdx >= 0 ? baseName.slice(dotIdx)  : '';
  const stem = dotIdx >= 0 ? baseName.slice(0, dotIdx) : baseName;
  let candidate = baseName, counter = 1;
  while (folder.getFilesByName(candidate).hasNext()) {
    candidate = stem + '(' + counter + ')' + ext;
    counter++;
  }
  return candidate;
}

/** Quản trị: tạo / đổi tên thư mục của TẤT CẢ dự án theo đúng quy cách */
function syncFolders(token){
  requireAdmin_(token);
  const sh = getSpreadsheet_().getSheetByName(CFG.SHEET_DA);
  const data = sh.getDataRange().getValues(); const hdr = data.shift() || [];
  const ca = _findCol_(hdr, ['maDA','maduan','projectid','ma']);
  const cb = _findCol_(hdr, ['tenDA','tenduan','projectname','ten']);
  const index = folderIndex_();
  const out = { created: 0, renamed: 0, ok: 0, total: 0 };
  for (const r of data) {
    const ma = String(r[ca] || '').trim(); if (!ma) continue;
    out.total++;
    out[ensureProjectFolder_(ma, String(r[cb] || ''), index).action]++;
  }
  return out;
}

/* ====================== Header helpers ====================== */
function _rmDiacritics_(s){ return stripVi_(s); }
function _normHeader_(s){ return _rmDiacritics_(s).toLowerCase().replace(/[^a-z0-9]+/g,''); }
function _findCol_(hdr, aliases){
  const map = Object.fromEntries(hdr.map((h,i)=>[_normHeader_(h), i]));
  for(const a of aliases){ const k=_normHeader_(a); if(map[k]!==undefined) return map[k]; }
  return -1;
}
function _emailsOfCell_(v){
  return String(v||'').split(/[;,]/).map(x=>x.trim().toLowerCase()).filter(Boolean);
}
function _roleIs_(role, target){ return _normHeader_(role) === _normHeader_(target); }

/** Chạy fn trong khóa kịch bản để tránh ghi chồng khi nhiều người thao tác */
function withLock_(fn){
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ====================== Auth ====================== */
function getUserByEmail_(email){
  const sh=getSpreadsheet_().getSheetByName(CFG.SHEET_USERS);
  const data=sh.getDataRange().getValues(); if(!data.length) return null;
  const hdr=data[0]||[];
  const c_email = _findCol_(hdr, ['email','mail','tai khoan','account']);
  const c_pin   = _findCol_(hdr, ['pin','ma pin','passcode']);
  const c_role  = _findCol_(hdr, ['role','vai tro','quyen','nhom']);
  const c_nt    = _findCol_(hdr, ['nha thau','ten nha thau','contractor','nha_thau']);
  for(let r=1;r<data.length;r++){
    const em = String(data[r][c_email]||'').toLowerCase();
    if(em === String(email||'').toLowerCase()){
      return {
        email: String(email),
        pin  : String(c_pin>=0 ? (data[r][c_pin]||'') : ''),
        role : c_role>=0 ? (data[r][c_role]||'') : '',
        nhaThau: c_nt>=0 ? (data[r][c_nt]||'') : ''
      };
    }
  }
  return null;
}

function login(email,pin){
  const u=getUserByEmail_(email);
  if(!u) throw new Error('Email chưa được cấp quyền trong NguoiDung.');
  if(String(u.pin||'') !== String(pin||'')) throw new Error('PIN không đúng.');
  const token=Utilities.getUuid();
  CacheService.getScriptCache().put('t:'+token, JSON.stringify(u), 3600);
  return { token, profile:{ email:u.email, role:u.role, nhaThau:u.nhaThau, isAdmin:_roleIs_(u.role,'Admin') } };
}

function assertAuth(token){
  const raw=CacheService.getScriptCache().get('t:'+token);
  if(!raw) throw new Error('Phiên đăng nhập hết hạn');
  return JSON.parse(raw);
}

function requireAdmin_(token){
  const u = assertAuth(token);
  if(!_roleIs_(u.role,'Admin')) throw new Error('Chức năng này chỉ dành cho tài khoản Admin.');
  return u;
}

/* ====================== Danh mục Dự án ====================== */
function listProjects(token){
  const u = assertAuth(token);
  const ss = getSpreadsheet_();
  const shDA = ss.getSheetByName(CFG.SHEET_DA);
  const shGT = ss.getSheetByName(CFG.SHEET_GT);
  if(!shDA || !shGT) throw new Error('Thiếu sheet DuAn hoặc GoiThau');
  const dDA = shDA.getDataRange().getValues(); if(!dDA.length) return [];
  const dGT = shGT.getDataRange().getValues(); if(!dGT.length) return [];
  const hDA = dDA.shift(), hGT = dGT.shift();
  const c_maDA_DA  = _findCol_(hDA, ['maDA','maduan','projectid','ma']);
  const c_tenDA_DA = _findCol_(hDA, ['tenDA','tenduan','projectname','ten']);
  if(c_maDA_DA<0 || c_tenDA_DA<0) throw new Error('Sheet DuAn thiếu maDA/tenDA.');
  const c_maDA_GT  = _findCol_(hGT, ['maDA','maduan','projectid','ma']);
  const c_email_GT = _findCol_(hGT, ['emailNhaThau','email nha thau','contractoremail','email']);
  if(c_maDA_GT<0) throw new Error('Sheet GoiThau thiếu maDA.');
  const isAdmin = _roleIs_(u.role,'Admin');
  const isUser  = _roleIs_(u.role,'User');
  const loginEmail = String(u.email||'').toLowerCase();
  const allowed = new Set();
  if(isAdmin){
    // Admin thấy mọi dự án, kể cả dự án mới nhập chưa có gói thầu
    for(const r of dDA){ allowed.add(String(r[c_maDA_DA]||'').trim()); }
  } else if(isUser){
    if(c_email_GT<0) return [];
    for(const r of dGT){
      const emails=_emailsOfCell_(r[c_email_GT]);
      if(emails.includes(loginEmail)) allowed.add(String(r[c_maDA_GT]||'').trim());
    }
  } else { return []; }
  return dDA
    .filter(r => allowed.has(String(r[c_maDA_DA]||'').trim()))
    .map(r => {
      const id = String(r[c_maDA_DA]||'').trim(), name = String(r[c_tenDA_DA]||'').trim();
      return { id, name, folder: projectFolderName_(id, name) };
    });
}

/* ====================== Danh mục Gói thầu ====================== */
function listPackages(token, maDA){
  const u = assertAuth(token);
  const sh = getSpreadsheet_().getSheetByName(CFG.SHEET_GT);
  if(!sh) throw new Error('Không tìm thấy sheet '+CFG.SHEET_GT);
  const data = sh.getDataRange().getValues(); if(!data.length) return [];
  const hdr  = data.shift();
  const c_maDA = _findCol_(hdr, ['maDA','maduan','projectid','ma']);
  const c_maGT = _findCol_(hdr, ['maGT','magoithau','packageid','magoi','ma']);
  const c_tenGT= _findCol_(hdr, ['tenGT','tengoithau','packagename','tengoi','ten']);
  const c_email= _findCol_(hdr, ['emailNhaThau','email nha thau','contractoremail','email']);
  if(c_maDA<0 || c_maGT<0 || c_tenGT<0) throw new Error('Sheet GoiThau thiếu maDA/maGT/tenGT.');
  const key = String(maDA||'').trim();
  const isAdmin = _roleIs_(u.role,'Admin');
  const isUser  = _roleIs_(u.role,'User');
  const loginEmail = String(u.email||'').toLowerCase();
  return data
    .filter(r => String(r[c_maDA]||'').trim() === key)
    .filter(r => {
      if(isAdmin) return true;
      if(isUser){
        if(c_email<0) return false;
        return _emailsOfCell_(r[c_email]).includes(loginEmail);
      }
      return false;
    })
    .map(r => ({ id:String(r[c_maGT]||'').trim(), name:String(r[c_tenGT]||'').trim() }));
}

/* ====================== Tra tên DA/GT ====================== */
function getProjectAndPackageNames_(maDA, maGT){
  const ss=getSpreadsheet_();
  let tenDA=''; {
    const sh=ss.getSheetByName(CFG.SHEET_DA);
    const data=sh.getDataRange().getValues(); const hdr=data.shift()||[];
    const ca=_findCol_(hdr,['maDA','maduan','projectid','ma']);
    const cb=_findCol_(hdr,['tenDA','tenduan','projectname','ten']);
    for(const r of data){ if(String(r[ca]||'').trim()===String(maDA||'').trim()){ tenDA=String(r[cb]||'').trim(); break; } }
  }
  let tenGT=''; {
    const sh=ss.getSheetByName(CFG.SHEET_GT);
    const data=sh.getDataRange().getValues(); const hdr=data.shift()||[];
    const ca=_findCol_(hdr,['maDA','maduan','projectid','ma']);
    const cb=_findCol_(hdr,['maGT','magoithau','packageid','magoi','ma']);
    const cc=_findCol_(hdr,['tenGT','tengoithau','packagename','tengoi','ten']);
    for(const r of data){
      if(String(r[ca]||'').trim()===String(maDA||'').trim() && String(r[cb]||'').trim()===String(maGT||'').trim()){
        tenGT=String(r[cc]||'').trim();
        break;
      }
    }
  }
  return {tenDA, tenGT};
}

/* ====================== KIỂM TRA PHÁP LÝ CHỮ KÝ SỐ ĐỘNG ====================== */
function verifyPdfHasSignature_(blob){
  const mime = (blob.getContentType()||'').toLowerCase();
  if(mime!=='application/pdf' && mime!=='application/octet-stream') {
    throw new Error('Chỉ tiếp nhận tệp định dạng PDF.');
  }

  const bytes = blob.getBytes();
  const size = bytes.length;
  const cap = Math.min(size, 1024);
  let headerStr = '';
  for(let i=0; i<cap; i++) headerStr += String.fromCharCode(bytes[i]);
  if(!headerStr.startsWith('%PDF')) throw new Error('Tệp tải lên không phải định dạng PDF hợp lệ.');

  const base64Data = Utilities.base64Encode(bytes);
  const payload = {
    sp_id: VERIFY_GATEWAY.SP_ID,
    token: VERIFY_GATEWAY.TOKEN,
    file_name: blob.getName(),
    file_base64: base64Data
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(VERIFY_GATEWAY.API_URL, options);
    const resCode  = response.getResponseCode();
    const resText  = response.getContentText();

    if (resCode !== 200) {
      throw new Error('Cổng xác thực chữ ký số phản hồi lỗi hệ thống (Mã: ' + resCode + ').');
    }

    const result = JSON.parse(resText);

    if (!result.hasSignature) {
      throw new Error('Tài liệu chưa được thực hiện ký số.');
    }

    if (!result.isValid) {
      let detailedMsg = 'Tài liệu ký số không hợp lệ pháp lý.';
      if (result.signatures && result.signatures.length > 0) {
        const errorDetails = result.signatures
          .filter(s => !s.isValid)
          .map(s => s.signerName + ': ' + (s.error || 'Lỗi không xác định'));
        detailedMsg += ' Phát hiện lỗi ở các chữ ký sau:\n- ' + errorDetails.join('\n- ');
      } else if (result.message) {
        detailedMsg += ' ' + result.message;
      }
      throw new Error(detailedMsg);
    }

    const validSigs = (result.signatures || [])
      .filter(s => s.isValid)
      .map(s => s.signerName + ' (cấp bởi ' + (s.issuer || 'CA') + ')');
    Logger.log('✅ Xác thực mật mã thành công. Người ký hợp lệ: ' + validSigs.join(', '));
    return true;

  } catch (e) {
    throw new Error('Lỗi quy trình kiểm tra chữ ký số: ' + e.message);
  }
}

/* ====================== Lưu file ký số ====================== */
function saveSignedOnly(token, maDA, maGT, file, signedByCDT){
  const u = assertAuth(token);
  if(!file || !file.dataBase64) throw new Error('Thiếu dữ liệu tệp');
  if(!String(maDA||'').trim()) throw new Error('Chưa chọn dự án.');

  const blob = Utilities.newBlob(
    Utilities.base64Decode(file.dataBase64), 'application/pdf', file.name||'upload.pdf'
  );

  verifyPdfHasSignature_(blob);

  // Idempotency 15s
  const md5 = Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, blob.getBytes())
  );
  const idemKey = ['idem',(u.email||'').toLowerCase(),String(maDA||''),String(maGT||''),md5].join('|');
  const cache = CacheService.getScriptCache();
  if(cache.get(idemKey)) return { ok:true, dedup:true, message:'Bỏ qua bản sao trong cửa sổ 15s.' };
  cache.put(idemKey,'1',15);
  const {tenDA, tenGT} = getProjectAndPackageNames_(maDA, maGT);

  // Tên file: maDA-tenGT_signed.pdf
  const safeTenGT = String(tenGT||'').replace(/[\\\/:*?"<>|]+/g,'_').trim();
  const suffix    = signedByCDT ? '_signed_signed' : '_signed';
  const finalName = String(maDA||'').trim() + '-' + safeTenGT + suffix + '.pdf';

  // Thư mục dự án: [Mã dự án]-[Ten_du_an]
  const projectFolder = getOrCreateProjectFolder_(maDA, tenDA);
  const savedName     = uniqueFileName_(projectFolder, finalName);
  const gFile         = projectFolder.createFile(blob).setName(savedName).setDescription('Signed PDF');
  const fileUrl       = gFile.getUrl();

  // Ghi vào Sheet (cột G = Trạng thái)
  getSpreadsheet_().getSheetByName(CFG.SHEET_TL)
    .appendRow([new Date(), maDA, maGT, savedName, fileUrl, u.email||'', 'SIGNED']);

  sendTelegram_(
    '📂 <b><a href="' + fileUrl + '">Tài liệu mới tải lên</a></b>\n'
    + '📌 Dự án: ' + maDA + '-' + (tenDA||'') + '\n'
    + '📌 Gói thầu: ' + (tenGT||'') + '\n'
    + '👤 Người nộp: ' + (u.email||'') + '\n'
    + '📎 File: <a href="' + fileUrl + '">' + savedName + '</a>'
  );

  let emailStatus = '';
  try {
    if (!u.email) {
      emailStatus = 'Không thể gửi email thông báo, vui lòng kiểm tra cài đặt email nhận';
    } else {
      const now = new Date().toLocaleString('vi-VN', {
        timeZone:'Asia/Ho_Chi_Minh', day:'2-digit', month:'2-digit',
        year:'numeric', hour:'2-digit', minute:'2-digit'
      });
      const htmlBody =
        '<div style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">'
        + '<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:32px 0;">'
        + '<tr><td align="center">'
        + '<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;'
        + 'overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,.10);max-width:600px;">'
        + '<tr><td style="background:linear-gradient(135deg,#1e40af 0%,#2563eb 60%,#0ea5e9 100%);padding:32px 36px 24px;">'
        + '<table width="100%" cellpadding="0" cellspacing="0"><tr>'
        + '<td style="color:#fff;">'
        + '<div style="font-size:13px;letter-spacing:2px;text-transform:uppercase;opacity:.85;margin-bottom:6px;">PMS eSign</div>'
        + '<div style="font-size:22px;font-weight:700;line-height:1.3;">📂 Tài liệu mới tải lên</div>'
        + '<div style="font-size:13px;opacity:.8;margin-top:6px;">Thông báo tự động từ hệ thống</div>'
        + '</td>'
        + '<td align="right" style="font-size:48px;opacity:.25;">📄</td>'
        + '</tr></table>'
        + '</td></tr>'
        + '<tr><td style="padding:28px 36px 8px;">'
        + '<p style="margin:0 0 16px;color:#374151;font-size:14px;line-height:1.6;">Xin chào, <b>' + (u.email||'') + '</b>.<br>'
        + 'Tài liệu ký số của bạn đã được <b style="color:#16a34a;">kiểm tra và tải lên thành công</b> vào hệ thống.</p>'
        + '</td></tr>'
        + '<tr><td style="padding:0 36px 24px;">'
        + '<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;font-size:14px;">'
        + '<tr><td style="padding:11px 16px;background:#f8fafc;font-weight:700;color:#6b7280;width:130px;border-bottom:1px solid #e5e7eb;">Dự án</td>'
        + '<td style="padding:11px 16px;color:#111827;border-bottom:1px solid #e5e7eb;">' + maDA + ' — ' + (tenDA||'') + '</td></tr>'
        + '<tr><td style="padding:11px 16px;background:#f8fafc;font-weight:700;color:#6b7280;border-bottom:1px solid #e5e7eb;">Gói thầu</td>'
        + '<td style="padding:11px 16px;color:#111827;border-bottom:1px solid #e5e7eb;">' + (tenGT||'') + '</td></tr>'
        + '<tr><td style="padding:11px 16px;background:#f8fafc;font-weight:700;color:#6b7280;border-bottom:1px solid #e5e7eb;">Người nộp</td>'
        + '<td style="padding:11px 16px;color:#111827;border-bottom:1px solid #e5e7eb;">' + (u.email||'') + '</td></tr>'
        + '<tr><td style="padding:11px 16px;background:#f8fafc;font-weight:700;color:#6b7280;border-bottom:1px solid #e5e7eb;">Tên file</td>'
        + '<td style="padding:11px 16px;border-bottom:1px solid #e5e7eb;"><a href="' + fileUrl + '" style="color:#2563eb;font-weight:600;text-decoration:none;">' + savedName + '</a></td></tr>'
        + '<tr><td style="padding:11px 16px;background:#f8fafc;font-weight:700;color:#6b7280;">Thời gian</td>'
        + '<td style="padding:11px 16px;color:#111827;">' + now + '</td></tr>'
        + '</table>'
        + '</td></tr>'
        + '<tr><td align="center" style="padding:4px 36px 32px;">'
        + '<a href="' + fileUrl + '" style="display:inline-block;background:linear-gradient(135deg,#1e40af,#2563eb);color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:13px 36px;border-radius:8px;letter-spacing:.3px;">🔗 &nbsp;Xem file trên Google Drive</a>'
        + '</td></tr>'
        + '<tr><td style="background:#f8fafc;border-top:1px solid #e5e7eb;padding:16px 36px;text-align:center;color:#9ca3af;font-size:12px;">Email này được gửi tự động bởi <b>PMS eSign</b>. Vui lòng không trả lời email này.</td></tr>'
        + '</table></td></tr></table></div>';

      MailApp.sendEmail({
        to      : u.email,
        subject : '[PMS eSign] ✅ Tải lên thành công: ' + savedName,
        htmlBody: htmlBody
      });
      emailStatus = 'Đã gửi email thông báo cho người dùng';
    }
  } catch(e) {
    emailStatus = 'Không thể gửi email thông báo, vui lòng kiểm tra cài đặt email nhận';
    Logger.log('Email error: ' + e.message);
  }

  return { ok:true, url:fileUrl, name:savedName, id:gFile.getId(), folder:projectFolder.getName(), emailStatus:emailStatus };
}

/* ====================== Đổi PIN ====================== */
function changePin(token, oldPin, newPin){
  const u=assertAuth(token);
  const sh=getSpreadsheet_().getSheetByName(CFG.SHEET_USERS);
  const data=sh.getDataRange().getValues(); const hdr=data[0]||[];
  const c_email=_findCol_(hdr,['email','mail','tai khoan','account']);
  const c_pin  =_findCol_(hdr,['pin','ma pin','passcode']);
  if(c_email<0||c_pin<0) throw new Error('Sheet NguoiDung thiếu cột Email/PIN');
  let row=-1, cur='';
  for(let r=1;r<data.length;r++){
    if(String(data[r][c_email]||'').toLowerCase()===String(u.email).toLowerCase()){
      row=r+1; cur=String(data[r][c_pin]||''); break;
    }
  }
  if(row<0) throw new Error('Không tìm thấy tài khoản');
  if(String(oldPin||'')!==cur) throw new Error('PIN hiện tại không đúng');
  if(String(newPin||'').length<4) throw new Error('PIN mới tối thiểu 4 ký tự');
  sh.getRange(row,c_pin+1).setValue(String(newPin||''));
  u.pin=String(newPin||'');
  CacheService.getScriptCache().put('t:'+token, JSON.stringify(u), 3600);
  return { ok:true };
}

/* ====================== Telegram ====================== */
function sendTelegram_(msg){
  try{
    if(!TELEGRAM.TOKEN||!TELEGRAM.CHAT_ID) return;
    const payload = {
      chat_id: TELEGRAM.CHAT_ID,
      text: msg,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    };
    if(Number(TELEGRAM.THREAD_ID)>0) payload.message_thread_id=Number(TELEGRAM.THREAD_ID);
    const resp=UrlFetchApp.fetch('https://api.telegram.org/bot'+TELEGRAM.TOKEN+'/sendMessage',{
      method:'post', contentType:'application/json',
      payload:JSON.stringify(payload), muteHttpExceptions:true
    });
    Logger.log('TG resp: '+resp.getContentText());
  }catch(e){ Logger.log('Telegram error: '+e); }
}

/* ====================== TEST EMAIL (chỉ chạy thủ công trong trình soạn thảo) ====================== */
function testEmail_(){
  const to = Session.getActiveUser().getEmail();
  MailApp.sendEmail({
    to,
    subject:'[PMS eSign] ✅ Test email '+new Date().toLocaleTimeString('vi-VN'),
    htmlBody:'<div style="font-family:Arial;padding:20px;"><h2 style="color:#2563eb;">✅ MailApp hoạt động bình thường</h2></div>'
  });
  Logger.log('✅ Gửi thành công đến: '+to);
}
