/** Trang chủ là giao diện Liquid Glass dùng chung với Google Apps Script (public/app.html).
 *  Tạo lại tệp này bằng: GAS_URL="https://script.google.com/macros/s/.../exec" npm run build:ui */
module.exports = {
  async rewrites() {
    return { beforeFiles: [{ source: '/', destination: '/app.html' }] };
  },
  async headers() {
    return [{ source: '/app.html', headers: [{ key: 'Cache-Control', value: 'no-cache' }] }];
  }
};
