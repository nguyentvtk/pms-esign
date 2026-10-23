/**
 * PMS eSign -> eSign.Files Intake Bridge Route
 * ---------------------------------------------------------------------------
 * Đẩy hồ sơ PDF đã ký số của nhà thầu/tư vấn sang hàng đợi cách ly
 * (external_submissions: PENDING_REVIEW) trên eSign.Files kèm:
 *   - idempotency_key = sha256("pms-esign:" + canonical_project_id + ":" + package_code + ":" + file_sha256)
 *   - Chữ ký bảo mật X-PMS-Signature (HMAC-SHA256)
 */
import crypto from 'crypto';

const ESIGN_CORE_URL = (process.env.ESIGN_CORE_URL || 'https://e-sign-files.vercel.app').replace(/\/$/, '');
const PMS_WEBHOOK_SECRET = process.env.PMS_WEBHOOK_SECRET || '';

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      canonical_project_id,
      package_code,
      package_name,
      submitter_email,
      document_title,
      file_name,
      file_base64,
      external_submission_id,
    } = body || {};

    const cleanProjId = String(canonical_project_id || '').trim().normalize('NFC');
    const cleanPkgCode = String(package_code || '').trim().normalize('NFC');
    const cleanEmail = String(submitter_email || '').trim().toLowerCase();
    const cleanFileName = String(file_name || 'signed_submission.pdf').trim();

    if (!cleanProjId || !cleanPkgCode || !cleanEmail || !file_base64) {
      return Response.json(
        { ok: false, message: 'Thiếu canonical_project_id, package_code, submitter_email hoặc file_base64.' },
        { status: 400 }
      );
    }

    const rawB64 = String(file_base64).replace(/^data:application\/pdf;base64,/, '');
    const fileBuf = Buffer.from(rawB64, 'base64');
    const fileSha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');
    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`pms-esign:${cleanProjId}:${cleanPkgCode}:${fileSha256}`)
      .digest('hex');

    const payload = {
      idempotency_key: idempotencyKey,
      external_submission_id: external_submission_id || '',
      canonical_project_id: cleanProjId,
      package_code: cleanPkgCode,
      package_name: package_name || '',
      submitter_email: cleanEmail,
      document_title: document_title || cleanFileName.replace(/\.pdf$/i, ''),
      file_name: cleanFileName,
      file_base64: rawB64,
    };

    const headers = { 'Content-Type': 'application/json' };
    if (PMS_WEBHOOK_SECRET) {
      const sigPayload = JSON.stringify({
        canonical_project_id: payload.canonical_project_id,
        package_code: payload.package_code,
        submitter_email: payload.submitter_email,
        file_name: payload.file_name,
      });
      headers['X-PMS-Signature'] = crypto
        .createHmac('sha256', PMS_WEBHOOK_SECRET)
        .update(sigPayload)
        .digest('hex');
    }

    const resp = await fetch(`${ESIGN_CORE_URL}/api/intake/pms-submissions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const data = await resp.json().catch(() => ({}));
    return Response.json(
      {
        ok: resp.ok && !!data.success,
        status: resp.status,
        idempotency_key: idempotencyKey,
        file_hash_sha256: fileSha256,
        esign_response: data,
      },
      { status: resp.ok ? 200 : resp.status }
    );
  } catch (err) {
    return Response.json(
      { ok: false, message: 'Lỗi cầu nối PMS -> eSign: ' + (err.message || String(err)) },
      { status: 502 }
    );
  }
}
