// src/app/api/verify/route.js
import verifyPDF from '@qlever-llc/verify-pdf';
import { describeSignature, explainFailure, verifyNoAttrs } from '../../../lib/sigFallback';

import { timingSafeEqual } from 'node:crypto';

const EXPECTED_SP_ID = process.env.VERIFY_SP_ID || 'pms_esign_commune';
// Token bí mật dùng chung với Apps Script (Script Properties → VERIFY_TOKEN). KHÔNG viết cứng trong mã.
const EXPECTED_TOKEN = process.env.VERIFY_TOKEN || '';

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

// Hàm khôi phục chuỗi Tiếng Việt bị lỗi font (mojibake) do decode sai sang Latin1
function cleanMojibake(str) {
  if (!str) return '';
  try {
    const cleaned = Buffer.from(str, 'latin1').toString('utf8');
    return cleaned;
  } catch (e) {
    return str;
  }
}

// Hàm kiểm tra danh sách CA Việt Nam được tin cậy
function checkTrustedCA(issuerName) {
  const cleaned = cleanMojibake(issuerName);
  const normalized = cleaned.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const trustedKeywords = [
    'co yeu chinh phu',
    'chinh phu',
    'neac',
    'nha nuoc',        // Cho "CA phục vụ các cơ quan Nhà nước"
    'ban co yeu',      // Cho "Ban Cơ yếu"
    'co quan',
    'vnpt',
    'viettel',
    'fpt',
    'bkav',
    'misa',
    'smartsign',
    'trustca',
    'ca2',
    'nacencomm',
    'cyberlotus',
    'safecert',
    'efy',
    'vigna',
    'lc-ca',
    'origin'
  ];
  return trustedKeywords.some(kw => normalized.includes(kw));
}

export async function POST(request) {
  try {
    const { sp_id, token, file_base64 } = await request.json();

    // 1. Kiểm tra thông tin định danh (Bảo mật tầng API)
    if (!EXPECTED_TOKEN) {
      return Response.json({ message: 'Máy chủ chưa cấu hình biến môi trường VERIFY_TOKEN.' }, { status: 500 });
    }
    if (!safeEqual(sp_id, EXPECTED_SP_ID) || !safeEqual(token, EXPECTED_TOKEN)) {
      return Response.json({ message: 'Unauthorized: Sai mã định danh hoặc token bảo mật.' }, { status: 401 });
    }

    if (!file_base64) {
      return Response.json({ message: 'Bad Request: Thiếu dữ liệu file b64.' }, { status: 400 });
    }

    // 2. Chuyển đổi dữ liệu chuỗi Base64 thành Buffer
    const pdfBuffer = Buffer.from(file_base64, 'base64');
    const pdfString = pdfBuffer.toString('binary');

    // 3. Quét tìm tất cả các cấu trúc chữ ký số và ByteRange bằng regex để kiểm tra tính toàn vẹn file
    const sigRegex = /\/Type\s*\/Sig/g;
    const sigMatches = [...pdfString.matchAll(sigRegex)];

    const byteRangeRegex = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
    const byteRangeMatches = [...pdfString.matchAll(byteRangeRegex)];

    if (sigMatches.length === 0 || byteRangeMatches.length === 0) {
      return Response.json({
        hasSignature: false,
        isValid: false,
        message: "Tài liệu chưa được thực hiện ký số."
      });
    }

    // 4. Sử dụng thư viện @qlever-llc/verify-pdf để xác thực mật mã học
    let result;
    try {
      result = verifyPDF(pdfBuffer);
    } catch (err) {
      return Response.json({
        hasSignature: true,
        isValid: false,
        message: `Lỗi cấu trúc tệp PDF hoặc chữ ký: ${err.message}`
      });
    }

    if (!result.signatures || result.signatures.length === 0) {
      // Chữ ký CMS không có authenticated attributes (Foxit...): tự xác thực bằng node-forge
      const alt = verifyNoAttrs(pdfBuffer);
      if (alt && alt.some(x => x.selfSigned)) alt.forEach(x => { x.authenticity = false; });
      if (alt) result = { ...result, signatures: alt };
    }

    if (!result.signatures || result.signatures.length === 0) {
      // Thư viện không đọc được chữ ký nhưng tệp CÓ vùng chữ ký: giải thích đúng nguyên nhân thay vì báo "chưa ký số"
      const info = describeSignature(pdfBuffer);
      return Response.json({
        hasSignature: true,
        isValid: false,
        signatures: [{ isValid: false, signerName: (info && info.signer) || 'Chữ ký số', issuer: (info && info.issuer) || '', error: explainFailure(info, result.message) }],
        message: explainFailure(info, result.message)
      });
    }

    const signaturesInfo = [];
    let allSignaturesValid = true;

    result.signatures.forEach((sig, index) => {
      const cert = sig.meta && sig.meta.certs && sig.meta.certs[0];
      let rawSignerName = cert && cert.issuedTo ? (cert.issuedTo.commonName || "Không xác định") : `Chữ ký số ${index + 1}`;
      let rawIssuerName = cert && cert.issuedBy ? (cert.issuedBy.commonName || cert.issuedBy.organizationName || "Không xác định") : "Không xác định";

      // Làm sạch chuỗi hiển thị
      const signerName = cleanMojibake(rawSignerName);
      const issuerName = cleanMojibake(rawIssuerName);

      const integrityOk = sig.integrity === true;
      const expired = sig.expired === true;
      const isTrustedCA = sig.selfSigned !== true && (checkTrustedCA(rawIssuerName) || sig.authenticity === true);

      let isValidSig = integrityOk && !expired && isTrustedCA;
      let error = "";
      if (!integrityOk) {
        error = "Chữ ký bị hỏng tính toàn vẹn (Văn bản bị sửa đổi sau khi thực hiện chữ ký này).";
      } else if (expired) {
        error = "Chứng thư số đã hết hạn hoặc chưa có hiệu lực.";
      } else if (!isTrustedCA) {
        error = `Chữ ký được cấp bởi CA không được tin cậy hoặc tự ký (${issuerName}).`;
      }

      if (!isValidSig) {
        allSignaturesValid = false;
      }

      signaturesInfo.push({
        isValid: isValidSig,
        signerName,
        issuer: issuerName,
        error: error || undefined
      });
    });

    // 5. Kiểm tra chèn đè tệp nhị phân sau chữ ký cuối cùng (expected size = c + d)
    const lastMatch = byteRangeMatches[byteRangeMatches.length - 1];
    const lastC = parseInt(lastMatch[3]);
    const lastD = parseInt(lastMatch[4]);
    const expectedFileSize = lastC + lastD;
    const actualFileSize = pdfBuffer.length;

    if (actualFileSize > expectedFileSize + 10) {
      allSignaturesValid = false;
      signaturesInfo.push({
        isValid: false,
        signerName: "Kiểm tra cấu trúc tệp PDF",
        error: "Kích thước tệp thực tế lớn hơn vùng dữ liệu được ký mật mã (Tài liệu bị chèn đè hình ảnh con dấu hoặc chỉnh sửa sau khi ký phát hành)."
      });
    }

    if (allSignaturesValid) {
      return Response.json({
        hasSignature: true,
        isValid: true,
        signatures: signaturesInfo,
        message: "Xác thực chữ ký số mật mã học thành công. Tài liệu toàn vẹn pháp lý."
      });
    } else {
      const errors = signaturesInfo.filter(s => !s.isValid).map(s => `${s.signerName}: ${s.error}`);
      return Response.json({
        hasSignature: true,
        isValid: false,
        signatures: signaturesInfo,
        message: `Xác thực chữ ký số thất bại. Chi tiết lỗi:\n- ${errors.join('\n- ')}`
      });
    }

  } catch (error) {
    return Response.json({ message: 'Lỗi xử lý hệ thống bên trong backend: ' + error.message }, { status: 500 });
  }
}
