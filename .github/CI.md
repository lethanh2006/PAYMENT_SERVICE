# CI trên GitHub

Workflow trong repo này là caller mỏng; logic thực thi nằm trong
[reusable Node CI](https://github.com/lethanh2006/Logger/blob/8f26f109b44c5fb0454a911d9dd8c601350c6281/.github/workflows/reusable-node-ci.yml)
của Logger. `uses:` và `platform-ref` được pin cùng full commit SHA, không dùng `@main`,
nên một thay đổi nền tảng không âm thầm ảnh hưởng mọi repository.

Mỗi push, Pull Request hoặc lần chạy thủ công sẽ cài dependency bằng `npm ci`,
chặn lỗ hổng production mức critical, lint, kiểm tra format, chạy test và build.
CI không cần `.env` thật hoặc các dependency runtime như database hay RabbitMQ.
Nhánh này chỉ chạy local nên không có workflow triển khai.

Chạy tương tự ở local:

```bash
npm ci --prefix ../logger/packages/observability --no-audit --no-fund
npm ci --no-audit --no-fund
npm audit --omit=dev --audit-level=critical
npm run lint
npm run format:check
npm test -- --ci --runInBand
npm run build
```

## Nâng phiên bản nền tảng

1. Commit và push thay đổi reusable workflow vào Logger.
2. Lấy full SHA Logger mới và cập nhật cả `uses:` lẫn `platform-ref` trên
   một service canary.
3. Chờ CI của canary thành công.
4. Cập nhật cùng SHA cho các service còn lại.
