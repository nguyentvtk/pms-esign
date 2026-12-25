// Phân tích chữ ký khi thư viện verify-pdf không xử lý được (ví dụ CMS không có authenticated attributes).
import forge from 'node-forge';

const fix = s => { try { return Buffer.from(s || '', 'latin1').toString('utf8'); } catch (e) { return s || ''; } };

/** Trả về mô tả chữ ký đầu tiên trong PDF: { signer, issuer, selfSigned, noAuthAttrs } hoặc null */
export function describeSignature(pdfBuffer) {
  try {
    const s = pdfBuffer.toString('binary');
    const m = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(s);
    if (!m) return null;
    const a = +m[2], c = +m[3];
    const hex = s.slice(a + 1, c - 1).replace(/[^0-9A-Fa-f]/g, '');
    const der = Buffer.from(hex.replace(/(00)+$/, ''), 'hex').toString('binary');
    const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, false));
    const cert = p7.certificates && p7.certificates[0];
    if (!cert) return { signer: '', issuer: '', selfSigned: false, noAuthAttrs: false };
    const cn = o => fix((o.getField('CN') || o.getField('O') || {}).value || '');
    const subj = cn(cert.subject), iss = cn(cert.issuer);
    const selfSigned = cert.subject.hash === cert.issuer.hash;
    const noAuthAttrs = !(p7.rawCapture && p7.rawCapture.authenticatedAttributes);
    return { signer: subj, issuer: iss, selfSigned, noAuthAttrs };
  } catch (e) { return null; }
}

/** Thông báo dễ hiểu cho người dùng */
export function explainFailure(info, libMessage) {
  if (info && info.selfSigned) {
    return 'Tệp có chữ ký số nhưng được ký bằng chứng thư TỰ TẠO (tự ký: "' + info.signer + '"), không do tổ chức cung cấp chứng thư số công cộng cấp. '
      + 'Vui lòng ký lại bằng chữ ký số USB Token / chứng thư số hợp lệ của nhà thầu.';
  }
  if (info && info.noAuthAttrs) {
    return 'Tệp có chữ ký nhưng cấu trúc chữ ký không chuẩn (thiếu thuộc tính xác thực) nên không thể xác thực. Vui lòng ký lại bằng phần mềm ký số chuẩn PAdES/CAdES.';
  }
  return 'Không đọc được chữ ký số trong tệp' + (libMessage ? ' (' + libMessage + ')' : '') + '. Vui lòng ký lại bằng phần mềm ký số chuẩn.';
}

/**
 * Xác thực chữ ký CMS KHÔNG có authenticated attributes (Foxit Reader / một số phần mềm ký ghi chữ ký trực tiếp lên giá trị băm của dữ liệu).
 * Thư viện verify-pdf không hỗ trợ dạng này. Trả về mảng tương thích với kết quả verifyPDF().signatures
 * hoặc null nếu không xử lý được (ví dụ có authenticated attributes, hoặc lỗi cấu trúc).
 */
export function verifyNoAttrs(pdfBuffer) {
  try {
    const s = pdfBuffer.toString('binary');
    const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
    const out = [];
    let m;
    while ((m = re.exec(s))) {
      const a = +m[1], b = +m[2], c = +m[3], d = +m[4];
      if (a !== 0 || c + d > pdfBuffer.length) return null;
      const hex = s.slice(b + 1, c - 1).replace(/[^0-9A-Fa-f]/g, '');
      const trimmed = hex.replace(/(00)+$/, '');
      const der = Buffer.from(trimmed.length % 2 ? trimmed + '0' : trimmed, 'hex').toString('binary');
      const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, false));
      const cap = p7.rawCapture || {};
      if (cap.authenticatedAttributes) return null; // đã có attrs: để thư viện chính xử lý
      const certs = p7.certificates || [];
      if (!certs.length || !cap.signature || !cap.digestAlgorithm) return null;
      const md = forge.pki.oids[forge.asn1.derToOid(cap.digestAlgorithm)];
      if (!md || !forge.md[md]) return null;
      // chọn chứng thư ký: khớp issuerAndSerialNumber nếu có, mặc định chứng thư đầu
      const signed = Buffer.concat([pdfBuffer.subarray(0, b), pdfBuffer.subarray(c, c + d)]);
      const digest = forge.md[md].create().update(signed.toString('binary')).digest().getBytes();
      let integrity = false, cert = null;
      for (const cd of certs) {
        try { if (cd.publicKey.verify(digest, cap.signature)) { integrity = true; cert = cd; break; } } catch (e) { /* thử chứng thư kế */ }
      }
      if (!cert) cert = certs[0];
      const now = new Date();
      const expired = now < cert.validity.notBefore || now > cert.validity.notAfter;
      const nm = o => ((o.getField('CN') || o.getField('O') || {}).value) || '';
      const selfSigned = cert.subject.hash === cert.issuer.hash;
      out.push({
        verified: integrity && !expired && !selfSigned,
        integrity,
        expired,
        authenticity: false,
        selfSigned,
        noAuthAttrs: true,
        meta: { certs: [{ issuedTo: { commonName: nm(cert.subject) }, issuedBy: { commonName: nm(cert.issuer) } }] }
      });
    }
    return out.length ? out : null;
  } catch (e) { return null; }
}
