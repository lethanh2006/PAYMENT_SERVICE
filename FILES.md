# Payment: giải thích từng file

Tài liệu này đi qua từng file trong repo `payment`: file đó làm gì, ai gọi nó và vì sao nó có mặt. Ba tài liệu khác đã có, ở đây không chép lại:

- `README.md`: luồng chính, cách chạy local, cách chạy test.
- `COMMON.md`: request đi qua middleware, guard và filter theo thứ tự nào.
- `PAYMENT.md`: kiến thức nền (transaction, khoá, idempotency, outbox, saga, đối soát), mọi tình huống tranh chấp và lỗi, test chứng minh, cách vận hành hoàn tiền. Tài liệu này chỉ ra mục cần đọc ở PAYMENT.md khi muốn biết *vì sao*; ở đây chỉ nói *file nào làm gì*.

Hai phần là bản sao, chỉ ghi điểm khác:

- Lớp PostgreSQL (`src/database/database.module.ts`, `database.options.ts`, `data-source.ts`) chép từ `auth`. Giải thích đầy đủ, kèm thuật ngữ PostgreSQL và TypeORM, ở [`auth/FILES.md`](../auth/FILES.md) mục 7.
- File công cụ (`eslint.config.mjs`, `.prettierrc`, `nest-cli.json`, `tsconfig*.json`, `.github/`) và `common/errors/app.exception.ts` giống hệt todo. Thuật ngữ Nest ở [`todo/FILES.md`](../todo/FILES.md).

Khác các service khác, phần lớn `common/` của Payment là của riêng nó (mục 6). Payment có một route công khai cho PayOS, trả lỗi validation 422, và gắn nội dung nghiệp vụ vào chữ ký Gateway.

## 1. Service này làm gì

Payment lo toàn bộ phần tiền của đơn căn tin trả qua PayOS:

| Việc | File chính | Bảng |
| --- | --- | --- |
| Tạo hoặc lấy lại link PayOS; xem trạng thái và lịch sử | `payment.controller.ts`, `payment.service.ts` | `payments` |
| Nhận webhook PayOS, ghi nhận tiền về | `payos-webhook.controller.ts`, `payment.repository.ts` | `webhook_receipts`, `payments`, `outbox_events`, `refund_cases` |
| Báo Canteen "đơn đã trả" | `outbox.publisher.ts`, `rabbitmq.service.ts` | `outbox_events` |
| Đóng thanh toán online khi đơn bị huỷ hoặc đã thu tiền mặt | `payment.service.ts` (`releaseOrderLinks`) | `order_payment_closures`, `payments` |
| Đánh dấu link hết hạn; hỏi PayOS khi webhook lỡ | `payment-expiry.worker.ts`, `payment-reconciliation.worker.ts` | `payments` |
| Hồ sơ hoàn tiền | `refund.*`, `canteen-unapplied.consumer.ts` | `refund_cases` |

- **Hạ tầng:** cổng 5006. PostgreSQL riêng (`payment-postgres`, cổng máy dev 5433). RabbitMQ dùng cả để gửi lẫn nhận. Không dùng MongoDB, không dùng Redis.
- **Gọi ra ngoài:** chỉ gọi PayOS (`https://api-merchant.payos.vn`). Không gọi service nội bộ nào qua HTTP; Canteen nhận tin qua RabbitMQ.
- **Ai gọi Payment:** chỉ Gateway. Webhook cũng vậy: PayOS gọi vào Gateway, Gateway chuyển tới Payment.

Route ở Gateway và route tương ứng ở Payment:

| Gateway | Ai được gọi (Gateway kiểm) | Route ở Payment |
| --- | --- | --- |
| `POST /api/payment/orders/:orderId/payos` | Mọi người đã đăng nhập | `POST /api/payment/create-qr` |
| `GET /api/payment/orders/:orderId` | Mọi người đã đăng nhập | cùng đường dẫn |
| `GET /api/payment/payments/:paymentId` | Mọi người đã đăng nhập | cùng đường dẫn |
| `GET /api/payment/history` | Mọi người đã đăng nhập | cùng đường dẫn |
| `POST /api/payment/webhooks/payos` | Công khai (`@Public()`), dành cho PayOS | cùng đường dẫn |
| `GET /api/payment/refunds` | ADMIN, MANAGER, CASHIER | cùng đường dẫn |
| `POST /api/payment/refunds/:caseId/resolve` | ADMIN, MANAGER, CASHIER | cùng đường dẫn |
| `PATCH /api/canteen/orders/:id/cancel` và `PATCH /api/canteen/orders/:id/payment/cash`, sau khi Canteen làm xong | Theo route Canteen | `POST /api/payment/orders/:orderId/release-links` |

Kiểm vai trò:

- Payment không có `RolesGuard`. Service tự so `role` (đã đổi về chữ thường) với `admin`, `manager`, `cashier`; ba vai trò này gọi chung là *nhân viên*.
- Người tạo link phải là chủ đơn hoặc nhân viên; người xem một payment cũng vậy. Hồ sơ hoàn tiền chỉ nhân viên được xem và chốt.
- Auth chỉ có hai vai trò `admin` và `user`. Thực tế chỉ admin xem được payment của người khác và xử lý được hoàn tiền.

## 2. Luồng tiền trong một trang

Sơ đồ đầy đủ ở PAYMENT.md mục 2; vòng đời trạng thái ở mục 3.

1. **Tạo link.** Gateway đọc đơn từ Canteen bằng quyền của người gọi. Đơn phải đang `status = CREATED` và `paymentStatus = PENDING`, nếu không Gateway trả `ORDER_NOT_PAYABLE`. Gateway lấy `finalAmount` của đơn (client không gửi số tiền) và gọi `create-qr` với `{ orderId, orderUserId, amount }`, chữ ký gắn cả ba giá trị.
2. **Payment cấp link.**
   - Đơn đã đóng: 409.
   - Đơn có payment `SUCCESS`, hoặc có link `PENDING` còn hạn cùng số tiền và cùng chủ đơn: trả lại payment đó.
   - Còn lại: gọi PayOS tạo link mới (hạn 15 phút) rồi lưu dưới khoá theo đơn. Link cũ còn hạn bị thay thì huỷ phía PayOS.
3. **Khách trả** bằng mã QR (`qrCode` là chuỗi VietQR, client tự vẽ) hoặc trang `checkoutUrl` của PayOS.
4. **PayOS gọi webhook** vào Gateway, Gateway chuyển tới Payment. Payment kiểm checksum, rồi làm mọi việc sau trong một transaction:
   1. Ghi biên nhận; trùng thì dừng.
   2. Khoá payment theo `orderCode`, kiểm trạng thái và số tiền.
   3. Hợp lệ thì chuyển `SUCCESS` và ghi một dòng outbox. Không hợp lệ thì biên nhận thành `REVIEW_REQUIRED` và mở hồ sơ hoàn tiền.
5. **Outbox** gửi `payment.succeeded.v1` vào queue `canteen.payment.succeeded.v1`, mỗi giây một lượt.
6. **Canteen** chuyển đơn sang `PAID`. Không áp được (đơn đã huỷ, đã trả, lệch tiền) thì Canteen gửi `canteen.payment.unapplied.v1` vào queue `payment.canteen.payment.unapplied.v1`, và Payment mở hồ sơ hoàn tiền.
7. **Chạy nền:**
   - Mỗi phút đánh dấu `EXPIRED` các link `PENDING` đã quá hạn.
   - Mỗi phút hỏi PayOS các link chưa chốt, để bắt tiền về mà webhook bỏ lỡ.
8. **Đơn bị huỷ hoặc thu tiền mặt.** Gateway gọi `release-links`. Payment ghi dấu "đơn đã đóng", chuyển link `PENDING` sang `CANCELLED` và huỷ chúng phía PayOS.
9. **Nhân viên** xem hồ sơ hoàn tiền, chuyển trả khách bằng tay qua ngân hàng, rồi chốt `REFUNDED` hoặc `DISMISSED`.

## 3. Thuật ngữ riêng

Thuật ngữ chung (transaction, khoá, idempotency, outbox, saga, đối soát) ở PAYMENT.md mục 1 và 13.

| Từ | Nghĩa trong code |
| --- | --- |
| `orderCode` | Số nguyên duy nhất PayOS bắt buộc cho mỗi link. Payment tạo bằng giây hiện tại × 100000 cộng 5 chữ số ngẫu nhiên, lưu dạng chuỗi ở cột `payment_code`. Đây không phải mã đơn Canteen. |
| `orderId` | Mã đơn Canteen (ObjectId, 24 ký tự hex). Theo thời gian một đơn có thể có nhiều payment, nhưng cùng lúc chỉ có tối đa một `PENDING` và một `SUCCESS`. |
| `paymentLinkId` | Mã link phía PayOS; dùng để huỷ link và để hỏi trạng thái khi đối soát. |
| `reference` | Mã giao dịch ngân hàng của một lần tiền về. |
| Mã sự kiện (`provider_event_id`) | `<paymentLinkId>:<reference>`, cắt còn 128 ký tự. Webhook và đối soát cho ra cùng một mã với cùng một giao dịch, nên giao dịch chỉ được ghi một lần. |
| Checksum key | `PAYOS_CHECKSUM_KEY`, khoá HMAC dùng để ký yêu cầu gửi PayOS và kiểm dữ liệu PayOS gửi về. |
| Ngữ cảnh ký | Chuỗi JSON gắn thêm vào chữ ký Gateway của ba route (`create-qr`, `release-links`, chốt hồ sơ). Nhờ vậy chữ ký bị bắt được không dùng được cho đơn, số tiền hay kết quả khác. |
| Biên nhận | Một dòng `webhook_receipts`. Mỗi giao dịch PayOS báo về, qua webhook hay qua đối soát, có đúng một dòng. |
| Dấu đóng | Một dòng `order_payment_closures`: đơn không còn nhận thanh toán online. |
| Hồ sơ hoàn tiền | Một dòng `refund_cases`: một khoản tiền vào phải trả lại khách. |
| Advisory lock | `pg_advisory_xact_lock(hashtext(orderId))`: khoá theo mã đơn, tự nhả khi transaction kết thúc. Mọi lần tạo link và đóng đơn của cùng một đơn chạy lần lượt. |

## 4. Cây thư mục

```
payment/
├── .env.example                biến môi trường mẫu (mục 5)
├── README.md, COMMON.md, PAYMENT.md, FILES.md
├── scripts/payment-smoke.mjs   kiểm thử nhanh service đang chạy (gọi PayOS thật)
└── src/
    ├── main.ts                 khởi động, ValidationPipe trả 422
    ├── app.module.ts
    ├── core/core.module.ts     middleware, guard, filter, logger
    ├── common/
    │   ├── errors/             app.exception.ts (bản sao), error-codes.ts
    │   ├── filters/            global-exception.filter.ts (riêng)
    │   ├── guards/             gateway-auth.guard.ts
    │   ├── interfaces/         request-context, http-outcome
    │   ├── logging/            logger.ts
    │   ├── middleware/         request-id (hai nhánh), public-request-outcome
    │   ├── pipes/              validation-exception.ts
    │   ├── security/           gateway-signature.service.ts, payment-request-context.ts
    │   └── utils/              user.util.ts
    ├── database/
    │   ├── database.module.ts, database.options.ts, data-source.ts
    │   ├── entities/           5 bảng (mục 7)
    │   └── migrations/         7 migration
    └── modules/
        ├── payment/            controller, service, repository, PayOS, worker, hoàn tiền
        ├── outbox/             gửi sự kiện "đã trả"
        ├── rabbitmq/           kết nối, gửi, nhận
        └── health/
```

Mỗi spec nằm cạnh file nó kiểm tra (mục 13).

## 5. File ở gốc repo

`.github/`, `eslint.config.mjs`, `.prettierrc`, `nest-cli.json`, `tsconfig.json`, `tsconfig.build.json` giống hệt todo; `.gitignore` giống auth.

### `package.json`

Script như auth (`migration:run`, `migration:show`, `migration:revert` và bản `:compiled` không build lại), thêm:

| Script | Làm gì |
| --- | --- |
| `test:smoke` | `node --env-file-if-exists=.env --env-file-if-exists=../.env scripts/payment-smoke.mjs`. Đọc `payment/.env` rồi `backend/.env`; Node cho file sau thắng, nên `backend/.env` thắng, giống thứ tự mà service dùng. Biến môi trường thật thắng cả hai (đã thử với Node 22). |

Dependency khác auth: không có `@nestjs/jwt`, `bcryptjs`, `google-auth-library`, `redis`. Vẫn có `amqplib` (RabbitMQ), `typeorm`, `@nestjs/typeorm`, `pg`.

### `.env.example`

| Biến | Ý nghĩa |
| --- | --- |
| `NODE_ENV` | `production` thì chữ ký Gateway là bắt buộc, như `PAYMENT_REQUIRE_SIGNATURE=true`. Compose đặt `production`; `npm run dev` đặt `development`. |
| `PORT` | Cổng HTTP, mặc định 5006. |
| `PAYMENT_DB_HOST`, `PAYMENT_DB_PORT` | Máy và cổng PostgreSQL. Mặc định trong code là `127.0.0.1` và 5432; file mẫu ghi 5433 (cổng của container dev). |
| `PAYMENT_DB_USER`, `PAYMENT_DB_PASSWORD`, `PAYMENT_DB_NAME` | Bắt buộc. Máy dev: `postgres` / `123456` / `nrapp`. `npm run dev` ở `backend/` tự điền các biến `PAYMENT_DB_*`. |
| `PAYMENT_DB_SSL` | `true` thì bật SSL. |
| `PAYMENT_DB_RUN_MIGRATIONS` | `false` thì không tự chạy migration khi khởi động. |
| `PAYMENT_INTERNAL_SECRET` | Khoá HMAC dùng chung với Gateway, phải giống hệt bên Gateway. Đã đặt thì Payment luôn kiểm chữ ký. Khi chữ ký bắt buộc, khoá phải có ít nhất 32 ký tự, nếu không service không khởi động. `npm run dev` dừng ngay nếu `backend/.env` thiếu biến này. |
| `PAYMENT_REQUIRE_SIGNATURE` | `true` thì bắt buộc có khoá và chữ ký. Không đặt khoá và không bắt buộc thì Payment nhận mọi request; chỉ dùng ở local, khi khởi động có log cảnh báo. `npm run dev` và Compose đều đặt `true`. |
| `PAYMENT_SIGNATURE_MAX_AGE_MS` | Độ lệch tối đa giữa giờ ký và giờ của Payment, tính cả hai chiều. Mặc định 300000 (5 phút). |
| `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` | Thông tin kênh thanh toán trên trang PayOS. Thiếu một biến thì service không khởi động. |
| `PAYOS_RETURN_URL`, `PAYOS_CANCEL_URL` | Trang PayOS đưa khách về sau khi trả hoặc huỷ. Bắt buộc. |
| `PAYMENT_CODE_PREFIX` | Tiền tố nội dung chuyển khoản, 2–6 ký tự A-Z hoặc 0-9, mặc định `NRP`. Nội dung chuyển khoản là tiền tố cộng phần đuôi của `orderCode`, tổng cộng 9 ký tự. Sai định dạng thì service không khởi động. |
| `PAYMENT_INTENT_TTL_MINUTES` | Thời hạn của link, mặc định 15 phút. Phải là số nguyên dương, nếu không service không khởi động. |
| `PAYMENT_EXPIRY_INTERVAL_MS` | Chu kỳ đánh dấu link hết hạn. Mặc định 60000; tối thiểu 5000, giá trị sai thì dùng 60000. |
| `PAYMENT_RECONCILE_INTERVAL_MS` | Chu kỳ đối soát với PayOS. Mặc định 60000; tối thiểu 10000, giá trị sai thì dùng 60000. |
| `PAYMENT_OUTBOX_INTERVAL_MS` | Chu kỳ gửi outbox. Mặc định 1000; tối thiểu 250, giá trị sai thì dùng 1000. |
| `PAYMENT_OUTBOX_MAX_ATTEMPTS` | `0` (mặc định): thử lại mãi. Số dương: sau ngần ấy lần thì đặt `failed_at` và dừng hẳn; chỉ bật khi đã có cảnh báo và cách gửi lại bằng tay. |
| `PAYMENT_PUBLIC_ENTRY_LOG_REJECTIONS` | `true` thì ghi một dòng log cho mỗi webhook bị từ chối 4xx. Mặc định tắt, vì Gateway đã ghi log mọi request đi qua nó. |
| `Rabbitmq_Host`, `Rabbitmq_Port`, `Rabbitmq_Username`, `Rabbitmq_Password` | Kết nối RabbitMQ; thứ tự ưu tiên ở mục 10. |
| `LOG_LEVEL`, `LOG_FORMAT`, `DEPLOYMENT_ENVIRONMENT` | Như todo: chỉ có tác dụng khi là biến môi trường thật (xem `todo/FILES.md`). |

Chạy bằng Compose:

- Mục `environment:` đặt sẵn `NODE_ENV=production`, `PAYMENT_REQUIRE_SIGNATURE=true`, `PAYMENT_DB_*` trỏ tới `payment-postgres:5432` và `Rabbitmq_*` trỏ tới `rabbitmq:5672`.
- `environment:` thắng `env_file` (`payment/.env`). Vì thế `Rabbitmq_Host=localhost` chép từ file mẫu không làm hỏng kết nối trong container, khác với trường hợp của mail.
- `PAYOS_*` lấy từ `payment/.env`. Compose báo lỗi ngay nếu `backend/.env` thiếu `PAYMENT_INTERNAL_SECRET`.

### `README.md`, `COMMON.md`, `PAYMENT.md`

- `README.md`: luồng chính 7 bước, chạy local, mở tunnel để PayOS gọi được webhook, chạy test và test tranh chấp.
- `COMMON.md`: thứ tự đọc code, hai nhánh request (Gateway và webhook công khai), trách nhiệm từng thư mục trong `common/`.
- `PAYMENT.md`: tài liệu chính về tiền (672 dòng). Khi đổi bất kỳ đường tiền nào thì sửa nó cùng lúc với code.

### `scripts/payment-smoke.mjs`

Kiểm thử nhanh một Payment **đang chạy**, chạy bằng `npm run test:smoke`.

- **Cần:** `PAYMENT_INTERNAL_SECRET`, `PAYOS_CHECKSUM_KEY`, và Payment đang chạy với tài khoản PayOS thật. Script gọi thẳng Payment (mặc định `http://127.0.0.1:5006`, đổi bằng `PAYMENT_SMOKE_BASE_URL`) và tự ký như Gateway.
- **Các bước:**
  1. Gửi `create-qr` với số tiền bị sửa sau khi ký: phải nhận 401.
  2. Tạo link thật: payment `PENDING`, có `orderCode` và `checkoutUrl`.
  3. Gửi webhook giả (ký bằng checksum key) với số tiền lệch: phải nhận `reviewRequired: 1` và payment vẫn `PENDING`.
  4. Gửi cùng một webhook đúng hai lần song song: đúng một `processed`, một `duplicate`.
  5. Đọc lại payment: phải là `SUCCESS`.
- **Để lại dấu vết thật, nên chỉ chạy khi chấp nhận được:**
  - Một link PayOS thật (125000 đồng, đổi bằng `PAYMENT_SMOKE_AMOUNT`) còn mở phía PayOS tới khi hết hạn 15 phút. Script không huỷ link này.
  - Một hồ sơ hoàn tiền `PAYMENT_REVIEW` do webhook lệch tiền mở.
  - Nếu Canteen đang chạy: thêm một hồ sơ `ORDER_UNAPPLIED`, vì mã đơn là ngẫu nhiên nên Canteen không tìm thấy đơn.
  - Các hồ sơ này cần chốt `DISMISSED`.

## 6. Khởi động và `common/`: khác todo nhiều

### `src/main.ts`

Khác todo ở các điểm sau:

- Không có `dns.setServers` (không dùng MongoDB) và không bật CORS (chỉ Gateway gọi).
- `rawBody: true`: không còn chỗ nào dùng (mục 14).
- `ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true, exceptionFactory: createValidationException })`:
  - Field không có trong DTO làm request bị từ chối, chứ không bị bỏ qua lặng lẽ.
  - Lỗi được trả về dạng 422 (xem `common/pipes/` bên dưới).
- Khởi động lỗi thì ghi log `process.bootstrap.failed` mức `fatal` rồi thoát với mã 1. Ví dụ: thiếu `PAYOS_*`, khoá Gateway quá ngắn, hoặc database vẫn không vào được sau 10 lần thử cách nhau 3 giây (`retryAttempts`, `retryDelay` trong `database.options.ts`).

### `src/app.module.ts`

`ConfigModule` (đọc `../.env` rồi `.env`, file đầu thắng), `CoreModule`, `DatabaseModule`, `RabbitMQModule`, `HealthModule`, `PaymentModule`, `OutboxModule`. `RabbitMQModule` là `@Global()` nên `OutboxModule` và `PaymentModule` dùng được `RabbitMQService` mà không cần import.

### `src/core/core.module.ts`

- `@Global()`. Đăng ký `GatewaySignatureService`, `GatewayAuthGuard`, `PublicRequestOutcomeMiddleware`, `LoggerLifecycleService` và `GlobalExceptionFilter` (`APP_FILTER`). Export chữ ký và guard để controller dùng.
- Middleware chia hai nhánh:
  - `POST api/payment/webhooks/payos`: `PublicRequestIdMiddleware`, rồi `PublicRequestOutcomeMiddleware`.
  - Mọi route còn lại: `RequestIdMiddleware`.

### `common/errors/`

`app.exception.ts` giống hệt mọi service. `error-codes.ts` có 15 mã:

| Mã | HTTP | Khi nào |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | Thiếu header `x-user-payload`. |
| `AUTH_PAYLOAD_INVALID` | 401 | Payload không giải được, hoặc không có `_id`/`id`. |
| `ORDER_ID_INVALID` | 400 | `release-links` với mã đơn không phải 24 ký tự hex. |
| `ORDER_PAYMENT_CLOSED` | 409 | Tạo link cho đơn đã huỷ hoặc đã thu tiền mặt. |
| `PAYMENT_NOT_FOUND` | 404 | `payments/:paymentId` không có. |
| `ORDER_PAYMENT_NOT_FOUND` | 404 | Đơn chưa có payment nào. |
| `PAYMENT_USER_UNKNOWN` | 403 | Không lấy được id người gọi (qua HTTP thì guard đã chặn trước). |
| `PAYMENT_CREATE_FORBIDDEN` | 403 | Tạo link cho đơn của người khác mà không phải nhân viên. |
| `PAYMENT_READ_FORBIDDEN` | 403 | Xem payment của người khác mà không phải nhân viên. |
| `PAYOS_SIGNATURE_INVALID` | 400 | Webhook sai checksum hoặc sai cấu trúc. |
| `PAYOS_ORDER_CODE_INVALID` | 400 | `orderCode` không phải số nguyên dương. |
| `PAYOS_AMOUNT_INVALID` | 400 | `amount` không phải số nguyên dương. |
| `REFUND_CASE_NOT_FOUND` | 404 | Chốt hồ sơ không có. |
| `REFUND_ALREADY_RESOLVED` | 409 | Hồ sơ đã chốt; câu thông báo kèm trạng thái đã chốt. |
| `REFUND_FORBIDDEN` | 403 | Không phải nhân viên mà xem hoặc chốt hồ sơ. |

Lỗi khi gọi PayOS (502, 503) cố ý không có trong danh mục: đó là lỗi hạ tầng, bộ lọc ghi log và trả `INTERNAL_ERROR`.

### `common/filters/global-exception.filter.ts` (riêng)

- Không dùng `handleOriginHttpException` như các service khác. Filter tự làm cùng việc bằng `classifyException` và thêm hai điều:
  1. Ghi `errorCode` và `validationFields` vào `response.locals.observabilityOutcome`, để `PublicRequestOutcomeMiddleware` biết mã lỗi khi ghi log webhook bị từ chối.
  2. Trả `details.fields` cho lỗi validation.
- Lỗi dự kiến (4xx có mã): body `{ statusCode, code, message, details?, requestId }`, không ghi log.
- Lỗi ngoài dự kiến (5xx, bug, PayOS, database): ghi `http.request.failed` kèm `errorId`, trả `{ statusCode, code: 'INTERNAL_ERROR', message: 'Internal server error', requestId, errorId }`.

Đã chạy thử với bản build:

| Ném ra | Client nhận |
| --- | --- |
| `new AppException('REFUND_ALREADY_RESOLVED', { status: 'REFUNDED' })` | 409 `REFUND_ALREADY_RESOLVED`, "Hồ sơ đã được chốt REFUNDED trước đó" |
| Lỗi chữ ký Gateway (`UnauthorizedException` có câu tiếng Việt) | 401 `UNAUTHORIZED` kèm đúng câu đó |
| Body sai | 422 `VALIDATION_ERROR`, "Dữ liệu không hợp lệ", `details.fields` |
| `ParseUUIDPipe` gặp chuỗi không phải UUID | 400 `BAD_REQUEST`, "Validation failed (uuid is expected)" |
| Readiness 503, PayOS 502 hoặc 503 | Giữ status, nhưng body là `INTERNAL_ERROR` kèm `errorId`. Log ghi câu gốc, ví dụ "PostgreSQL chưa sẵn sàng", "RabbitMQ chưa sẵn sàng", "PayOS từ chối yêu cầu: …", "Không kết nối được PayOS" |

### `common/pipes/validation-exception.ts`

- `createValidationException(errors)` đi hết cây lỗi của class-validator và gom đường dẫn của mọi field có lỗi (`a.b.c`).
- Bỏ tên field lạ (không khớp `[A-Za-z0-9_[\]-]`, dài 1–100 ký tự), bỏ trùng, giữ tối đa 50.
- Trả `UnprocessableEntityException` 422: `{ code: 'VALIDATION_ERROR', message: 'Dữ liệu không hợp lệ', details: { fields } }`.
- Hệ quả:
  - Câu thông báo viết trong DTO không bao giờ tới client; client chỉ thấy tên field.
  - Payment không mắc lỗi "câu tiếng Việt làm mất tên field" mà các service dùng `handleOriginHttpException` gặp.
  - Giá trị người dùng gửi lên cũng không lọt vào response.

### `common/guards/gateway-auth.guard.ts`

Gắn trên `PaymentController` và `RefundController`; webhook không dùng guard này.

1. Thiếu `x-user-payload` thì trả 401 `AUTH_REQUIRED`.
2. Gọi `GatewaySignatureService.assertTrusted` với ngữ cảnh ký. Chỉ request POST mới có ngữ cảnh:
   - đường dẫn kết thúc bằng `/create-qr`: `createQrRequestContext(body.orderId, body.orderUserId, body.amount)`;
   - `/orders/:id/release-links`: mã đơn lấy trên đường dẫn và `body.reason`;
   - `/refunds/:id/resolve`: mã hồ sơ lấy trên đường dẫn và `body.outcome`;
   - route khác chỉ ký danh tính.
3. Giải base64 thành JSON. Không giải được, hoặc không có `_id`/`id`, thì trả 401 `AUTH_PAYLOAD_INVALID`.
4. Gắn `request.user`.

Guard không kiểm vai trò; việc đó nằm ở service. Guard chạy trước `ValidationPipe`, nên ngữ cảnh được dựng từ body thô. Body sai nhưng chữ ký đúng thì mới đi tới lỗi 422.

### `common/security/gateway-signature.service.ts`

Biến thể riêng của Payment:

- Chuỗi ký là `timestamp.requestId.payload`, có ngữ cảnh thì thêm `.ngữ cảnh`. Không có `METHOD:path` và không chặn phát lại (khác todo).
- Khoá `PAYMENT_INTERNAL_SECRET`. Chữ ký bắt buộc khi `PAYMENT_REQUIRE_SIGNATURE=true` hoặc `NODE_ENV=production`.
- `onModuleInit`: bắt buộc mà khoá ngắn hơn 32 ký tự thì không khởi động. Không có khoá thì ghi log cảnh báo.
- `assertTrusted`:
  - Không có khoá và không bắt buộc: cho qua mọi request.
  - Thiếu khoá, `x-request-id`, `x-user-signature` hoặc `x-user-timestamp`: 401 "Thông tin Gateway không hợp lệ".
  - Giờ ký lệch quá `PAYMENT_SIGNATURE_MAX_AGE_MS`: 401 "Thông tin Gateway đã hết hạn".
  - HMAC-SHA256 không khớp (so bằng `timingSafeEqual`): 401 "Chữ ký Gateway không hợp lệ".
- Ba lỗi này là `UnauthorizedException` của Nest, không phải mã trong danh mục, nên client nhận `code: 'UNAUTHORIZED'`.

### `common/security/payment-request-context.ts`

- Ba hàm trả chuỗi JSON dạng mảng, phần tử đầu là tên phiên bản:
  - `createQrRequestContext(orderId, orderUserId, amount)`: `payment.create-qr.v2`;
  - `releaseLinksRequestContext(orderId, reason)`: `payment.release-links.v1`;
  - `resolveRefundRequestContext(caseId, outcome)`: `payment.refund-resolve.v1`.
- `RELEASE_REASONS = ['ORDER_CANCELLED', 'PAID_IN_CASH']` và kiểu `ReleaseReason`.
- Bản sao ở `gateway/src/modules/payment/payment-request-context.ts` cho ra cùng chuỗi. Hai bản chỉ khác kiểu tham số (Gateway dùng kiểu chặt, Payment nhận `unknown` vì đọc từ body thô) và chú thích.
- Đổi một bên phải đổi bên kia. Đổi định dạng thì tăng số phiên bản.

### `common/middleware/request-id.middleware.ts`

Hai lớp dùng chung hàm `applyRequestCorrelation`:

- `RequestIdMiddleware` (mọi route trừ webhook): tin `x-request-id` của Gateway nếu đúng định dạng an toàn, và giữ `x-client-request-id` an toàn.
- `PublicRequestIdMiddleware` (webhook): không tin ID gửi tới, luôn tạo request ID mới. ID gửi tới, nếu đúng định dạng, được giữ làm `client_request_id`.
  - Với webhook, ID đó là `request_id` của Gateway.
  - Muốn nối log Gateway với log Payment của một webhook: tìm `client_request_id` ở Payment bằng `request_id` của Gateway.
- Cả hai ghi ID vào request, header request, header response và ngữ cảnh log (`runWithLogContext`).

### `common/middleware/public-request-outcome.middleware.ts`

- Chỉ chạy trên webhook và chỉ khi `PAYMENT_PUBLIC_ENTRY_LOG_REJECTIONS=true`.
- Khi một response 4xx kết thúc, ghi `http.request.rejected` kèm mã lỗi và tên field. Hai thông tin này đọc từ `response.locals.observabilityOutcome` mà filter đã đặt.

### `common/interfaces/`

- `request-context.interface.ts`:
  - `AuthenticatedUser`: `_id`, `id`, `role`, `username`, `email`, đều không bắt buộc.
  - `AuthenticatedRequest`: request Express có thêm `user`, `requestId`, `clientRequestId`.
  - Todo tách thành hai file; Payment gộp làm một.
- `http-outcome.interface.ts`: kiểu của `response.locals.observabilityOutcome` (`errorCode`, `validationFields`).

### `common/logging/logger.ts`, `common/utils/user.util.ts`

- `logger.ts`: như todo, tên service `payment`, adapter Nest tên `Payment`, flush log khi tắt.
- `user.util.ts`: `userIdOf(user)` trả `_id` (hoặc `id`) đã cắt khoảng trắng, rỗng thì `null`.

Payment không có `common/decorators/`, `common/enums/`, `roles.guard.ts`, `error.util.ts`, `authenticated-user.util.ts`.

## 7. `src/database/`

- `database.module.ts`, `database.options.ts`, `data-source.ts` như auth, chỉ khác:
  - tên hàm `paymentDatabaseOptions`;
  - biến `PAYMENT_DB_*`;
  - 5 entity, 7 migration;
  - bảng ghi migration `payment_migrations`.
- Không có `mongo-shape.ts`: Payment chưa từng dùng MongoDB. Response được dựng bằng `toResponse()` trong service.

### `entities/payment.entity.ts`: bảng `payments`

Một dòng là một link PayOS cấp cho một đơn.

| Cột | Ý nghĩa |
| --- | --- |
| `id` | uuid do Payment sinh. |
| `order_id`, `user_id` | Mã đơn Canteen và chủ đơn (varchar 64). |
| `payment_code` | `orderCode` PayOS dạng chuỗi, unique. Webhook tìm payment theo cột này. |
| `amount`, `currency` | Số tiền VND, kiểu bigint; `bigintNumberTransformer` đổi chuỗi pg trả về thành `number`. `currency` luôn là `VND`. |
| `status` | `PENDING`, `SUCCESS`, `EXPIRED`, `CANCELLED`, `REFUNDED`. `FAILED` và `REVIEW_REQUIRED` còn trong CHECK nhưng code không ghi nữa. |
| `payment_method`, `provider` | Luôn `PAYOS`. CHECK còn cho `VIETQR`, `CASSO` để dòng cũ vẫn hợp lệ. |
| `transfer_description` | Nội dung chuyển khoản (9 ký tự). |
| `qr_code`, `checkout_url`, `payment_link_id` | Chuỗi VietQR, trang thanh toán PayOS, mã link PayOS. |
| `destination_account` | Số tài khoản nhận mà PayOS trả về; không trả cho client. |
| `provider_transaction_id` | Mã sự kiện của lần tiền về đã ghi nhận. |
| `provider_reference`, `provider_metadata` | Mã giao dịch ngân hàng; thông tin phụ dạng jsonb (`paymentLinkId`, giờ giao dịch, ngân hàng và tên người chuyển). |
| `review_reason` | Không còn được ghi (luôn `null`). |
| `expires_at`, `paid_at` | Hạn của link; giờ tiền về theo PayOS. |
| `provider_status`, `reconciled_at` | Trạng thái link theo PayOS và lần đối soát gần nhất. |
| `created_at`, `updated_at` | Thời điểm tạo và sửa. |

Ràng buộc:

- **CHECK:** `ck_payments_amount_positive`, `ck_payments_currency`, `ck_payments_status`, `ck_payments_method`, `ck_payments_provider`.
- **Unique một phần (partial unique), là chốt chặn cuối cùng ở tầng database:**
  - `uq_payments_one_pending_order`: mỗi đơn tối đa một `PENDING`.
  - `uq_payments_one_success_order`: mỗi đơn tối đa một `SUCCESS`.
  - `uq_payments_provider_transaction`: một mã sự kiện chỉ ghi vào một payment.
- **Index:**
  - `idx_payments_order_created`, `idx_payments_user_created`: migration tạo với `created_at DESC`; entity không mô tả được chiều sắp xếp.
  - `idx_payments_status_expires`: cho worker hết hạn.
  - `idx_payments_reconcile`: index một phần trên `created_at`, chỉ gồm `PENDING`/`EXPIRED`, cho đối soát.

### `entities/webhook-receipt.entity.ts`: bảng `webhook_receipts`

- Một dòng cho mỗi giao dịch PayOS báo về. Unique `uq_webhook_provider_event (provider, provider_event_id)` là thứ làm webhook idempotent.
- `status`:
  - Dòng được chèn với `RECEIVED` rồi đổi thành `PROCESSED` hoặc `REVIEW_REQUIRED`, tất cả trong cùng transaction. Vì vậy dòng đã commit chỉ mang một trong hai trạng thái sau.
  - `DUPLICATE` và `REJECTED` còn trong CHECK `ck_webhook_status` nhưng không được ghi: giao dịch trùng không chèn dòng mới.
- `payment_id`: khoá ngoại `fk_webhook_payment`, `ON DELETE SET NULL`; `null` khi `orderCode` lạ.
- `payload_hash`: sha256 của 5 trường lõi. Cùng mã sự kiện mà khác mã băm thì kết quả `DUPLICATE` kèm lý do "payload không trùng khớp".
- `failure_reason`, `received_at`, `processed_at`: lý do cần xem lại và mốc thời gian. `signature_timestamp` không còn được ghi.

### `entities/outbox-event.entity.ts`: bảng `outbox_events`

- Một dòng là một sự kiện chờ gửi RabbitMQ, ghi cùng transaction với việc chuyển payment sang `SUCCESS`.
- `aggregate_id`: payment id; khoá ngoại `fk_outbox_payment`, `ON DELETE CASCADE`.
- `event_type`, `version`, `payload` (jsonb, chính là nội dung message), `request_id` (để log Canteen nối được với webhook).
- Trạng thái gửi:
  - `attempt_count`, `next_attempt_at` (mặc định `now()`), `last_error`;
  - `published_at`: đã gửi;
  - `failed_at`: bỏ hẳn, chỉ có khi `PAYMENT_OUTBOX_MAX_ATTEMPTS` > 0.
- Index `idx_outbox_pending (published_at, next_attempt_at)` để tìm việc đến hạn.

### `entities/order-payment-closure.entity.ts`: bảng `order_payment_closures`

- Khoá chính `order_id`. `reason` là `ORDER_CANCELLED` hoặc `PAID_IN_CASH` (CHECK `ck_order_payment_closures_reason`). `closed_at`.
- Một dòng nghĩa là đơn không nhận thanh toán online nữa. Không có code nào xoá dòng.

### `entities/refund-case.entity.ts`: bảng `refund_cases`

- Một dòng là một khoản tiền phải trả lại. Unique `uq_refund_cases_event (provider_event_id)`: mỗi giao dịch tối đa một hồ sơ.
- `source`:
  - `PAYMENT_REVIEW`: tiền về nhưng Payment không ghi nhận được.
  - `ORDER_UNAPPLIED`: Payment đã ghi nhận nhưng Canteen không áp được vào đơn.
- `status`: `OPEN`, `REFUNDED`, `DISMISSED`. CHECK `ck_refund_cases_resolution` buộc: `OPEN` khi và chỉ khi `resolved_at` rỗng.
- `payment_id` (khoá ngoại `fk_refund_cases_payment`, `ON DELETE SET NULL`), `order_id`, `amount` (CHECK `ck_refund_cases_amount`), `reason` (tối đa 255 ký tự).
- `resolved_by`, `resolution_note`, `resolved_at`: ai chốt, ghi chú, lúc nào.
- Index `idx_refund_cases_status_created` cho danh sách theo trạng thái.

### `migrations/`

| File | Làm gì |
| --- | --- |
| `1724000000000-initial-payment-schema.ts` | Tạo `payments`, `webhook_receipts`, `outbox_events` cùng index và ràng buộc (thời VietQR/Casso, cột `qr_url`). |
| `1724000001000-add-outbox-observability.ts` | Thêm `outbox_events.failed_at`. |
| `1724000002000-remove-outbox-trace-columns.ts` | Xoá `traceparent`, `tracestate` nếu database cũ còn (`IF EXISTS`). |
| `1724000003000-switch-to-payos.ts` | Đổi `qr_url` thành `qr_code`; thêm `checkout_url`, `payment_link_id`; CHECK nhận thêm `PAYOS`; mặc định chuyển sang `PAYOS`. |
| `1724000004000-add-payos-reconciliation.ts` | Thêm trạng thái `CANCELLED`, cột `provider_status`, `reconciled_at` và index `idx_payments_reconcile`. Khi hoàn tác, `CANCELLED` đổi thành `EXPIRED`. |
| `1724000005000-add-order-payment-closures.ts` | Tạo `order_payment_closures`. |
| `1724000006000-add-refund-cases.ts` | Tạo `refund_cases`. |

## 8. `src/modules/payment/`

### `payment.module.ts`

Ba controller (`PaymentController`, `PayosWebhookController`, `RefundController`) và tám provider: `PaymentService`, `PaymentRepository`, `PayosClient`, `PaymentExpiryWorker`, `PaymentReconciliationWorker`, `RefundRepository`, `RefundService`, `CanteenUnappliedConsumer`.

### `payment.controller.ts`

Có `@UseGuards(GatewayAuthGuard)` trên cả lớp.

| Route | Ngữ cảnh ký | Service | Trả về | Lỗi |
| --- | --- | --- | --- | --- |
| `POST /api/payment/create-qr` | đơn, chủ đơn, số tiền | `createQr` | 201, `PaymentResponse` | 409 `ORDER_PAYMENT_CLOSED`; 403 `PAYMENT_CREATE_FORBIDDEN`, `PAYMENT_READ_FORBIDDEN`; 422; PayOS lỗi thì 502 hoặc 503 |
| `POST /api/payment/orders/:orderId/release-links` | mã đơn, lý do | `releaseOrderLinks` | 200, `{ cancelledLinks }` | 400 `ORDER_ID_INVALID`; 422 khi `reason` sai |
| `GET /api/payment/history` | không | `getHistory` | 200, payment của chính người gọi, mới nhất trước; `limit` 1–100, mặc định 20 | 422 |
| `GET /api/payment/orders/:orderId` | không | `getLatestForOrder` | 200, payment mới nhất của đơn | 404 `ORDER_PAYMENT_NOT_FOUND`; 403 `PAYMENT_READ_FORBIDDEN` |
| `GET /api/payment/payments/:paymentId` | không | `getPayment` | 200 | 400 khi không phải UUID; 404 `PAYMENT_NOT_FOUND`; 403 |

`release-links` không kiểm quyền theo người gọi: Gateway chỉ ký ngữ cảnh này sau khi Canteen đã huỷ đơn hoặc đã thu tiền mặt, nên chữ ký thay cho kiểm quyền.

`PaymentResponse` gồm `paymentId`, `orderId`, `orderCode` (số), `amount`, `currency`, `status`, `paymentMethod`, `checkoutUrl`, `qrCode`, `description`, `expiresAt`, `paidAt`, `createdAt`.

### `payos-webhook.controller.ts`

- `POST /api/payment/webhooks/payos`, không có guard: xác thực bằng checksum PayOS ở service.
- Sai chữ ký thì 400 `PAYOS_SIGNATURE_INVALID`. Chữ ký đúng thì luôn trả 200 `{ success: true, processed, duplicate, reviewRequired }`, mỗi trường là 0 hoặc 1, kể cả khi giao dịch cần xem lại. Trả 200 để PayOS không gửi lại.
- Gateway parse JSON rồi gửi lại đúng object đó, không phải byte gốc. Chữ ký PayOS tính trên các trường của `data`, nên việc này không ảnh hưởng.

### `refund.controller.ts`

`@UseGuards(GatewayAuthGuard)` trên cả lớp:

| Route | Ngữ cảnh ký | Trả về | Lỗi |
| --- | --- | --- | --- |
| `GET /api/payment/refunds` | không | 200, danh sách hồ sơ, mới nhất trước; lọc `status` (`OPEN`, `REFUNDED` hoặc `DISMISSED`); `limit` 1–100, mặc định 50 | 403 `REFUND_FORBIDDEN`; 422 |
| `POST /api/payment/refunds/:caseId/resolve` | mã hồ sơ, kết quả | 200, hồ sơ sau khi chốt | 403; 404 `REFUND_CASE_NOT_FOUND`; 409 `REFUND_ALREADY_RESOLVED`; 400 khi không phải UUID; 422 |

Một hồ sơ trả về gồm `refundId`, `paymentId`, `orderId`, `providerEventId`, `amount`, `reason`, `source`, `status`, `resolvedBy`, `resolutionNote`, `resolvedAt`, `createdAt`.

### `payment.service.ts`: `PaymentService`

Constructor đọc `PAYMENT_INTENT_TTL_MINUTES` và `PAYMENT_CODE_PREFIX`; giá trị sai thì ném lỗi và service không khởi động.

**`createQr(dto, user)`**

1. `assertCanCreateForOrder`: người gọi phải là chủ đơn (`orderUserId`) hoặc nhân viên, nếu không 403 `PAYMENT_CREATE_FORBIDDEN`.
2. `findClosure`: đơn đã đóng thì 409 `ORDER_PAYMENT_CLOSED`. Bước này chỉ để khỏi gọi PayOS vô ích; chốt chặn thật ở bước 5.
3. `findActiveForOrder`: có payment `SUCCESS` thì trả nó. Có link `PENDING` còn hạn, cùng số tiền và cùng chủ đơn, thì trả link đó. Trước khi trả có kiểm quyền xem.
4. Gọi PayOS tạo link:
   - `orderCode` mới;
   - nội dung chuyển khoản là tiền tố cộng các chữ số cuối, đủ 9 ký tự (`NRP` thì lấy 6 chữ số cuối);
   - hạn bằng bây giờ cộng TTL.

   Lời gọi PayOS nằm ngoài transaction, để không giữ khoá database trong lúc chờ mạng.
5. `createOrReuse` trong transaction có khoá theo đơn. Các kết quả có thể xảy ra:
   - Đơn vừa bị đóng trong lúc chờ PayOS: huỷ link vừa tạo, trả 409.
   - Request khác đã giữ link cho đơn: trả link đó, huỷ link vừa tạo.
   - Link cũ còn hạn nhưng khác số tiền hoặc khác chủ đơn: link cũ thành `EXPIRED` và bị huỷ phía PayOS, trả link mới.
6. Mọi lần huỷ link phía PayOS chạy nền (`void`). Lỗi chỉ ghi log `payment.payos.cancel.failed` mức warn; link đó tự hết hạn sau tối đa 15 phút.

**`releaseOrderLinks(orderId, reason)`**

- Mã đơn không phải 24 ký tự hex thì 400 `ORDER_ID_INVALID`.
- Gọi `closeOrder`, rồi chờ huỷ từng link phía PayOS (lỗi chỉ ghi log). Trả `{ cancelledLinks }`.
- Gọi lần hai: dấu đóng đã có, không còn link `PENDING`, nên trả `{ cancelledLinks: 0 }`.

**Các route đọc**

- `getPayment`: không có thì 404 `PAYMENT_NOT_FOUND`, sau đó kiểm quyền xem.
- `getLatestForOrder`: không có thì 404 `ORDER_PAYMENT_NOT_FOUND`, sau đó kiểm quyền xem.
- `getHistory`: chỉ payment có `user_id` là người gọi, kể cả khi người gọi là admin.

**`handlePayosWebhook(payload, requestId)`**

- `PayosClient.verifyWebhook` trả `data` nếu checksum đúng. Sai thì 400 `PAYOS_SIGNATURE_INVALID`.
- Giao dịch thành công khi cả `payload.code` lẫn `data.code` là `"00"`.
- Không thành công thì vẫn ghi biên nhận `REVIEW_REQUIRED` với lý do "PayOS báo giao dịch không thành công", nhưng không mở hồ sơ hoàn tiền vì không có tiền về.

**`recordPayosTransaction(transaction, providerValidationError, requestId)`**

Webhook và worker đối soát cùng đi qua hàm này.

1. `orderCode`, `amount` phải là số nguyên dương, nếu không 400 `PAYOS_ORDER_CODE_INVALID` hoặc `PAYOS_AMOUNT_INVALID`.
2. Các trường chữ được cắt khoảng trắng và giới hạn độ dài.
3. Mã sự kiện: `<paymentLinkId>:<reference>`. Thiếu `reference` thì dùng `orderCode`.
4. Mã băm: sha256 của chuỗi ký PayOS trên 5 trường (`amount`, `orderCode`, `paymentLinkId`, `reference`, `transactionDateTime`). Webhook và API tra cứu đều có đủ 5 trường này, nên cùng một giao dịch cho cùng một mã băm.
5. `paidAt`: giờ giao dịch PayOS (giờ Việt Nam). Đọc không được thì dùng giờ hiện tại.
6. Gọi `PaymentRepository.processPayosTransaction`.

Mã sự kiện và mã băm phải giống nhau ở cả hai nguồn. Đổi cách tính thì webhook và đối soát sẽ ghi cùng một khoản tiền hai lần.

**Hàm phụ**

- `nextOrderCode()`: giây hiện tại × 100000 cộng `randomInt(100000)`.
- `describe()`: tạo nội dung chuyển khoản. Tài khoản ngân hàng chưa liên kết qua PayOS chỉ nhận nội dung tối đa 9 ký tự.
- `cancelLink()`: huỷ link phía PayOS, nuốt lỗi và ghi log.
- `assertCanCreateForOrder()`, `assertCanRead()`: kiểm chủ đơn hoặc nhân viên.
- `toResponse()`: dựng `PaymentResponse`.
- `parsePayosDate(value)` (được export): đọc `YYYY-MM-DD HH:mm:ss` (hoặc có `T`) theo giờ Việt Nam. Sai định dạng hoặc sai lịch (như ngày 30/02) thì trả `null`.

### `payment.repository.ts`: `PaymentRepository`

| Method | Làm gì | Chốt chặn |
| --- | --- | --- |
| `createOrReuse(candidate)` | Trong transaction: khoá theo đơn; đơn đã đóng thì ném `OrderPaymentClosedError`. Khoá dòng `PENDING` mới nhất rồi mới đọc `SUCCESS`: có `SUCCESS` thì trả nó. Link còn hạn cùng số tiền, cùng chủ đơn thì trả link đó. Còn lại thì link cũ thành `EXPIRED`, chèn link mới, và trả kèm mã link cũ còn hạn để service huỷ. | Advisory lock theo đơn; khoá dòng `PENDING` (`pessimistic_write`); unique một `PENDING` mỗi đơn |
| `findClosure(orderId)` | Lý do đóng của đơn, hoặc `null`. | |
| `closeOrder(orderId, reason)` | Trong transaction: khoá theo đơn; chèn dấu đóng (đã có thì bỏ qua); chuyển mọi link `PENDING` của đơn sang `CANCELLED`; trả mã các link vừa huỷ. | Cùng advisory lock với `createOrReuse`; `UPDATE ... RETURNING` chỉ trả đúng các link mà câu lệnh này vừa huỷ |
| `findDueForReconciliation(input)` | Payment `PENDING`/`EXPIRED` có `payment_link_id`, tạo trong khoảng cho trước, trạng thái phía PayOS chưa chốt (`null`, `PENDING`, `PROCESSING`), lâu chưa hỏi lại. Lấy dòng chưa hỏi lần nào trước. | |
| `recordProviderStatus(id, status, final)` | Ghi trạng thái PayOS và `reconciled_at = now()`; nếu PayOS báo `CANCELLED` hoặc `EXPIRED` thì đổi luôn `status`. | `WHERE status IN ('PENDING','EXPIRED')`: không đè `SUCCESS` vừa được ghi song song |
| `findActiveForOrder(orderId)` | `SUCCESS` mới nhất, không có thì `PENDING` còn hạn mới nhất. | |
| `findById`, `findLatestByOrder`, `findHistory(userId, limit)` | Đọc theo id, theo đơn (mới nhất), theo người dùng (`take: limit`). | |
| `expirePendingPayments()` | `PENDING` đã quá `expires_at` thành `EXPIRED`; trả số dòng. | `WHERE status = 'PENDING'` |
| `processPayosTransaction(input)` | Ghi một lần tiền về, xem bên dưới. | Unique biên nhận; khoá dòng payment |

`processPayosTransaction` chạy trong một transaction:

1. **Ghi biên nhận.** `INSERT ... ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`.
   - Không chèn được nghĩa là giao dịch trùng: trả `DUPLICATE`, kèm lý do nếu mã băm khác.
   - Viết SQL thuần vì `orIgnore()` của TypeORM sinh `ON CONFLICT DO NOTHING` không nêu cột, nên bỏ qua cả xung đột ở ràng buộc khác.
   - Hai webhook giống nhau đến cùng lúc: câu `INSERT` thứ hai chờ câu thứ nhất commit rồi mới thấy trùng.
2. **Khoá payment** theo `payment_code` (`pessimistic_write`). Không có payment: biên nhận `REVIEW_REQUIRED` "Không tìm thấy mã thanh toán" và mở hồ sơ hoàn tiền.
3. **Kiểm hợp lệ.**
   - Đơn đã có payment `SUCCESS` khác: "Đơn hàng đã được thanh toán bằng một giao dịch khác".
   - Nếu không, gọi `validatePayosTransaction` (được export), kiểm theo thứ tự:
     1. PayOS báo không thành công;
     2. payment đã `SUCCESS`;
     3. trạng thái khác `PENDING`/`EXPIRED` (ví dụ `CANCELLED`);
     4. lệch số tiền.
   - Không hợp lệ thì biên nhận `REVIEW_REQUIRED` và mở hồ sơ hoàn tiền.
   - Payment `EXPIRED` vẫn nhận tiền, vì PayOS tự khoá link theo hạn: tiền đã về là tiền hợp lệ của link đó.
4. **Ghi nhận.**
   - Payment chuyển `SUCCESS`, kèm `provider_transaction_id`, `provider_reference`, `provider_metadata`, `paid_at`.
   - Chèn outbox `payment.succeeded.v1`. `payload` gồm `eventId`, `eventType`, `version`, `occurredAt` và `data`; `data` gồm `paymentId`, `orderId`, `userId`, `amount`, `currency`, `paymentMethod`, `providerTransactionId`, `paidAt`.
   - Biên nhận thành `PROCESSED`.

`openReviewRefundCase` (hàm trong file) mở hồ sơ `PAYMENT_REVIEW` trong cùng transaction. Nó bỏ qua khi PayOS báo giao dịch không thành công.

### `refund.repository.ts`: `RefundRepository` và `insertRefundCase`

- `insertRefundCase(manager, refundCase)` là hàm export, chạy trong transaction của bên gọi.
  - Câu lệnh: `INSERT ... ON CONFLICT (provider_event_id) DO NOTHING RETURNING id`, SQL thuần vì cùng lý do như trên. `reason` được cắt còn 255 ký tự.
  - Trả `true` nếu vừa mở hồ sơ mới.
- `openForUnappliedPayment(paymentId, reason)`: chạy trong transaction, khoá payment.
  - Không có payment: `UNKNOWN_PAYMENT`.
  - Payment không còn `SUCCESS` (đã `REFUNDED`): `NOT_SUCCESS`.
  - Còn lại: mở hồ sơ `ORDER_UNAPPLIED` với mã sự kiện là `provider_transaction_id` của payment (thiếu thì `payment:<id>`). Trả `OPENED`, hoặc `DUPLICATE` nếu hồ sơ đã có.
- `list(status, limit)`: lọc theo trạng thái nếu có, mới nhất trước.
- `resolve(caseId, outcome, resolvedBy, note)`: chạy trong transaction.
  1. `UPDATE ... WHERE id = $1 AND status = 'OPEN'`, rồi đọc lại hồ sơ.
  2. Không có hồ sơ: `NOT_FOUND`. Câu lệnh không đổi dòng nào: `ALREADY_RESOLVED`.
  3. Chốt `REFUNDED` một hồ sơ `ORDER_UNAPPLIED`: payment chuyển `SUCCESS` sang `REFUNDED` trong cùng transaction. Từ đó Canteen gửi lại sự kiện cũ cũng không mở thêm hồ sơ.

### `refund.service.ts`: `RefundService`

- `list(query, user)`, `resolve(caseId, dto, user)`:
  - Chỉ nhân viên (`assertStaff`), nếu không 403 `REFUND_FORBIDDEN`.
  - Ghi chú được cắt khoảng trắng; rỗng thì lưu `null`.
  - Chốt xong ghi log `payment.refund.resolved`.
- `recordUnapplied(message)`: xử lý message của `CanteenUnappliedConsumer`.
  - `eventType` phải là `canteen.payment.unapplied.v1`, `data` là object, `paymentId` là UUID. Sai thì ném `UnprocessableMessage`, message vào hàng `.dead`.
  - Payment không tồn tại cũng vào `.dead`, thay vì thử lại mãi.
  - Mở được hồ sơ: log warn `payment.refund.opened`. Trùng hoặc payment đã hoàn: log info `payment.refund.skipped`; không ném lỗi để message không bị thử lại.

### `canteen-unapplied.consumer.ts`

Khi module khởi động, đăng ký `RefundService.recordUnapplied` cho queue `payment.canteen.payment.unapplied.v1`, đặt tên theo `<service nhận>.<loại sự kiện>`. Tên này phải khớp với `PAYMENT_UNAPPLIED_QUEUE` bên Canteen.

### `payment-expiry.worker.ts`: `PaymentExpiryWorker`

- Chạy `expirePendingPayments()` ngay khi khởi động, rồi lặp lại mỗi `PAYMENT_EXPIRY_INTERVAL_MS`.
- Timer dùng `unref()`, nên không giữ tiến trình sống khi tắt.
- Lượt trước chưa xong thì bỏ qua lượt này.
- Có dòng đổi thì ghi log `payment.expiry.completed`; lỗi thì ghi `payment.expiry.failed`.

### `payment-reconciliation.worker.ts`: `PaymentReconciliationWorker`

Lưới an toàn khi webhook không tới (server tắt lúc PayOS gọi, mạng lỗi). Lý do và cách chứng minh ở PAYMENT.md mục 7.

- Lặp lại mỗi `PAYMENT_RECONCILE_INTERVAL_MS`, không chạy ngay lúc khởi động.
- Mỗi lượt lấy tối đa 20 payment qua `findDueForReconciliation`: tạo cách đây hơn 2 phút (dành thời gian cho webhook về trước) và chưa quá 24 giờ.
- Với mỗi payment:
  1. `PayosClient.getPaymentLink`.
  2. Mỗi giao dịch PayOS trả về đi qua `recordPayosTransaction`, cùng đường idempotent với webhook.
  3. `recordProviderStatus`.
- Lỗi ở một link chỉ ghi log `payment.reconcile.failed` mức warn rồi sang link khác; lượt sau hỏi lại.
- Log:
  - `payment.reconcile.recovered` (warn): bắt được tiền mà webhook lỡ.
  - `payment.reconcile.mismatch` (error, `PAYMENT_NEEDS_RECONCILIATION`): PayOS báo `PAID` nhưng không có giao dịch nào; cần kiểm tay.
  - `payment.reconcile.cancelled` (info): khách đã huỷ link trên trang PayOS.

### `payos.client.ts`: `PayosClient`

- **Constructor:** đọc 5 biến `PAYOS_*`; thiếu biến nào thì ném "Thiếu cấu hình …" và service không khởi động.
- **Gọi HTTP:** gửi tới `https://api-merchant.payos.vn` với header `x-client-id` và `x-api-key`, timeout 10 giây.
  - Lỗi mạng: 503 "Không kết nối được PayOS".
  - Response không phải JSON: 502.
  - `code` khác `"00"`: 502 "PayOS từ chối yêu cầu: <desc>".
- **Các method:**

  | Method | Gọi PayOS | Ghi chú |
  | --- | --- | --- |
  | `createPaymentLink(input)` | `POST /v2/payment-requests` | Gửi `orderCode`, `amount`, `description`, `returnUrl`, `cancelUrl`, `expiredAt` (giây Unix) và `signature`, trong đó chữ ký chỉ tính trên 5 trường. Kiểm chữ ký của `data` PayOS trả về; thiếu `paymentLinkId`, `checkoutUrl` hoặc `qrCode` thì 502. |
  | `cancelPaymentLink(id, reason)` | `POST /v2/payment-requests/{id}/cancel` | PayOS từ chối nếu link đã được trả. |
  | `getPaymentLink(id)` | `GET /v2/payment-requests/{id}` | Trả `status` và danh sách giao dịch. Không kiểm chữ ký: đây là request Payment tự gửi qua HTTPS kèm API key. |
  | `verifyWebhook(payload)` | không gọi | Trả `payload.data` nếu chữ ký đúng, ngược lại `null`. |

### `payos-signature.ts`

- `payosDataString(data)`: chuỗi PayOS dùng để ký `data`, làm đúng như SDK chính thức. Lệch một chi tiết thì chữ ký không bao giờ khớp.
  - Các trường được sắp theo tên khoá, nối thành `key=value&...`; trường `undefined` bị bỏ.
  - `null`, `"null"`, `"undefined"` thành chuỗi rỗng.
  - Mảng được JSON hoá, sau khi sắp khoá của từng phần tử.
- `signPayosData`: HMAC-SHA256 của chuỗi trên.
- `signPayosPaymentRequest`: yêu cầu tạo link chỉ ký 5 trường cố định (`amount`, `cancelUrl`, `description`, `orderCode`, `returnUrl`), không ký cả body.
- `verifyPayosData`: chữ ký phải là 64 ký tự hex; so bằng `timingSafeEqual`.

### `dto/`

| File | Trường |
| --- | --- |
| `create-payment-qr.dto.ts` | `orderId`, `orderUserId`: ObjectId. `amount`: số nguyên từ 1 tới `Number.MAX_SAFE_INTEGER`. |
| `payment-history-query.dto.ts` | `limit`: 1–100, mặc định 20. |
| `refund-query.dto.ts` | `status`: `OPEN`, `REFUNDED` hoặc `DISMISSED`, không bắt buộc. `limit`: 1–100, mặc định 50. |
| `release-links.dto.ts` | `reason`: một giá trị trong `RELEASE_REASONS`. |
| `resolve-refund.dto.ts` | `outcome`: `REFUNDED` hoặc `DISMISSED`. `note`: chuỗi, tối đa 500 ký tự, không bắt buộc. |

Câu thông báo trong các DTO không tới client (mục 6, `common/pipes/`). Gateway có DTO riêng cho `history`, `refunds` và `resolve`, và kiểm trước cùng các điều kiện đó.

## 9. `src/modules/outbox/`

Vì sao cần outbox (không gửi RabbitMQ thẳng trong webhook): PAYMENT.md mục 1.6 và 4.4.

### `outbox.repository.ts`: `OutboxRepository`

- `claimBatch()`: một câu SQL CTE nhận tối đa 20 sự kiện đến hạn. Đến hạn nghĩa là chưa gửi, chưa bỏ, và `next_attempt_at <= now()`; lấy theo `created_at`.
  - Dùng `FOR UPDATE SKIP LOCKED`: publisher khác bỏ qua dòng đang bị khoá.
  - Mỗi dòng nhận được tăng `attempt_count` và dời `next_attempt_at` thêm 30 giây. Đây là thời gian giữ chỗ: tiến trình chết giữa chừng thì 30 giây sau sự kiện được nhận lại.
- `markPublished(id)`: đặt `published_at = now()`, xoá `last_error`. Chỉ đổi dòng chưa gửi và chưa bỏ.
- `recordFailure(id, lastError, delaySeconds, exhausted)`: ghi lỗi, hẹn lần sau; `exhausted` thì đặt thêm `failed_at`.

### `outbox.publisher.ts`: `OutboxPublisher`

- `flush()` chạy ngay khi khởi động, rồi lặp lại mỗi `PAYMENT_OUTBOX_INTERVAL_MS`.
  - Bỏ qua lượt nếu lượt trước chưa xong, hoặc RabbitMQ chưa sẵn sàng. Vì vậy khi mất kết nối, outbox chỉ chờ và không tốn lượt thử.
- `publishOne(event)`:
  - Gửi `payload` vào queue `canteen.payment.succeeded.v1`, với `messageId` là mã sự kiện, `correlationId` là payment id, header `x-request-id`.
  - Chờ RabbitMQ xác nhận (publisher confirm), rồi `markPublished`.
- Gửi lỗi:
  - Thời gian chờ là `min(300, 2^min(attempt_count, 8))` giây, tức 2, 4, 8, … rồi dừng ở 256 giây. Thực tế không chạm mốc 300.
  - Chưa hết lượt: log warn `payment.outbox.publish.retry_scheduled`.
  - Hết lượt (chỉ khi `PAYMENT_OUTBOX_MAX_ATTEMPTS` > 0): log `payment.outbox.publish.exhausted`.
  - Câu lỗi được làm sạch (`sanitizeText`) và cắt còn 500 ký tự trước khi lưu.
- Có thể gửi trùng: đã gửi xong nhưng chưa kịp `markPublished` thì 30 giây sau gửi lại. Canteen bỏ qua sự kiện của payment đã áp vào đơn, nên trùng không gây hại.

## 10. `src/modules/rabbitmq/`

### `rabbitmq.module.ts`

`@Global()`, cung cấp và export `RabbitMQService`.

### `rabbitmq.service.ts`: `RabbitMQService`

**Kết nối**

- Đọc biến theo thứ tự ưu tiên:

  | Giá trị | Thứ tự đọc |
  | --- | --- |
  | Máy | `Rabbitmq_Host`, mặc định `localhost`. Không đọc `RABBITMQ_HOST`. |
  | Cổng | `Rabbitmq_Port`, rồi `RABBITMQ_AMQP_HOST_PORT`, rồi 5672. |
  | Tài khoản | `RABBITMQ_USER` thắng `Rabbitmq_Username`, mặc định `guest`. |
  | Mật khẩu | `RABBITMQ_PASSWORD` thắng `Rabbitmq_Password`, mặc định `guest`. |

- Dùng confirm channel: mỗi message gửi đi được broker xác nhận.
- Kết nối hoặc kênh lỗi, hay bị đóng: mất trạng thái sẵn sàng, thử kết nối lại mỗi 5 giây. Thất bại thì log "Kết nối lại RabbitMQ thất bại".
- Kết nối lại thì đăng ký lại mọi consumer.
- Khởi động khi RabbitMQ chưa lên thì không làm hỏng service: chỉ ghi cảnh báo và tự thử lại.
- `isReady()`: có cả kết nối lẫn kênh. Readiness và outbox dùng hàm này.

**Gửi (`publish`)**

- Khai báo `<queue>.dlq` và queue chính, đều `durable`, không có tham số khác.
- Gửi message `persistent`, kiểu `application/json`, kèm `messageId`, `correlationId` và header `x-request-id`.
- Chờ xác nhận (`waitForConfirms`).

**Nhận (`subscribe`)**

1. Khai báo queue chỉ với `durable`. Tham số phải giống hệt bên gửi, nếu không broker đóng kênh.
2. `prefetch(1)`: mỗi lần xử lý một message.
3. Request ID trong header (nếu đúng định dạng) được đưa vào ngữ cảnh log.
4. Xử lý xong mới `ack`.
5. Xử lý lỗi thì ghi log `rabbitmq.message.failed`, rồi chuyển message:

| Loại lỗi | Đi đâu |
| --- | --- |
| `UnprocessableMessage` hoặc nội dung không phải JSON | `<queue>.dead`, để xem bằng tay; không thử lại. |
| Lỗi khác (database tạm lỗi…) | `<queue>.retry`: quorum queue, TTL 5 giây, hết hạn thì dead-letter về queue chính. Không giới hạn số lần thử. |
| Không chép được sang `.retry` hoặc `.dead` | `nack` kèm requeue: message quay lại queue chính, không mất. |

Bản sao sang `.retry` hoặc `.dead` mang `messageId` mới nhưng giữ nguyên header. Bản gốc chỉ được `ack` sau khi bản sao đã được broker xác nhận.

Các queue Payment dùng:

| Queue | Hướng |
| --- | --- |
| `canteen.payment.succeeded.v1` | Payment gửi, Canteen nhận. |
| `canteen.payment.succeeded.v1.dlq` | Payment khai báo khi gửi; không bên nào ghi vào (mục 14). |
| `payment.canteen.payment.unapplied.v1` | Canteen gửi, Payment nhận. |
| `payment.canteen.payment.unapplied.v1.retry` và `payment.canteen.payment.unapplied.v1.dead` | Payment tạo khi xử lý lỗi. |

## 11. `src/modules/health/`

- `health.controller.ts`: `GET /health` và `GET /health/live` là liveness; `GET /health/ready` là readiness. Giống todo nhưng có kiểu trả về; không có chú thích lớp.
- `health.module.ts`: import `DatabaseModule`, `RabbitMQModule`.
- `health.service.ts`:
  - Liveness: `{ status: 'ok', service: 'payment' }`.
  - Readiness: chạy `SELECT 1` và hỏi `RabbitMQService.isReady()`. Đủ cả hai thì trả `{ status: 'ready', service: 'payment', dependencies: { postgresql: 'up', rabbitmq: 'up' } }`.
  - Thiếu một trong hai thì ném 503 "PostgreSQL chưa sẵn sàng" hoặc "RabbitMQ chưa sẵn sàng". Client chỉ thấy `INTERNAL_ERROR` kèm `errorId`; câu lỗi nằm trong log (mục 6).
- Compose dùng `/health/ready` làm healthcheck.

## 12. Chạy đồng thời: chỗ nào chặn

Bảng đầy đủ kèm lý do ở PAYMENT.md mục 5. Mỗi dòng dưới đây có test trên PostgreSQL thật trong `payment.concurrency.spec.ts`.

| Tình huống | Chặn bằng | Kết quả |
| --- | --- | --- |
| 10 request tạo link cho một đơn cùng lúc | Advisory lock theo đơn; unique một `PENDING` mỗi đơn | Chỉ giữ một link; link thừa bị huỷ phía PayOS. |
| 20 webhook trùng cùng lúc, hoặc webhook trùng với đối soát | Unique biên nhận, `INSERT ... ON CONFLICT DO NOTHING` | Ghi tiền và báo Canteen đúng một lần; các lần khác là `DUPLICATE`. |
| Hai người cùng chuyển tiền vào một link | Khoá dòng payment; lần sau thấy `SUCCESS` | Lần sau thành hồ sơ hoàn tiền. |
| Cấp link mới đúng lúc tiền về | `createOrReuse` khoá dòng `PENDING` trước khi đọc `SUCCESS` | Không ghi `EXPIRED` đè lên `SUCCESS`. |
| Đối soát chốt `CANCELLED` song song với tiền về | `recordProviderStatus` chỉ đổi dòng `PENDING`/`EXPIRED` | Không bao giờ vừa huỷ vừa báo đã trả. |
| Huỷ đơn song song với tạo link | Cùng advisory lock; dấu đóng | Không còn link mở cho đơn đã đóng. |
| Huỷ đơn đúng lúc tiền về | Khoá dòng payment; `closeOrder` chỉ đổi `PENDING` | Webhook thắng: `SUCCESS`, Canteen báo không áp được rồi mở hồ sơ. Đóng đơn thắng: `CANCELLED`, webhook mở hồ sơ. Đường nào tiền cũng có hồ sơ. |
| Một khoản phải hoàn mà webhook đến trùng | Unique `uq_refund_cases_event` | Đúng một hồ sơ. |
| Canteen báo cùng một khoản 10 lần cùng lúc | Khoá dòng payment; unique hồ sơ | Đúng một hồ sơ. |
| 10 nhân viên cùng bấm "đã hoàn tiền" | `UPDATE ... WHERE status = 'OPEN'` | Một người chốt, payment thành `REFUNDED`; chín người nhận 409. |
| Canteen gửi lại sự kiện của khoản đã hoàn | Payment đã `REFUNDED` nên trả `NOT_SUCCESS` | Không mở hồ sơ mới. |
| Hai publisher nhận outbox cùng lúc | `FOR UPDATE SKIP LOCKED`, giữ chỗ 30 giây | Mỗi sự kiện chỉ một bên nhận; gửi xong không nhận lại. |

## 13. Test

Chạy `npm test`. Bài cần PostgreSQL thật chỉ chạy khi đặt `PAYMENT_TEST_DATABASE_URL`. Ngoài ra có `npm run test:smoke` (mục 5) và kiểm thử đầu-cuối qua Gateway (PAYMENT.md mục 8.3).

| File | Kiểm tra |
| --- | --- |
| `common/errors/app.exception.spec.ts` | Như todo. |
| `common/filters/global-exception.filter.spec.ts` | Lỗi 4xx dự kiến không ghi log; lỗi 5xx ghi đúng một dòng và chỉ trả `errorId`. |
| `common/guards/gateway-auth.guard.spec.ts` | Ngữ cảnh ký đúng cho từng route: create-qr (đơn, chủ đơn, số tiền), release-links (mã đơn trên đường dẫn, lý do trong body), chốt hồ sơ (mã hồ sơ, kết quả). Route khác chỉ ký danh tính. |
| `common/middleware/public-request-outcome.middleware.spec.ts` | Mặc định tắt; bật thì ghi đúng một `http.request.rejected`. |
| `common/middleware/request-id.middleware.spec.ts` | Nhánh Gateway giữ request ID. Nhánh webhook tạo ID mới và giữ ID an toàn của bên gọi; ID sai định dạng bị bỏ. |
| `common/pipes/validation-exception.spec.ts` | Chỉ trả tên field, không đưa giá trị đầu vào vào response. |
| `modules/outbox/outbox-observability.spec.ts` | Giữ request ID; chỉ ghi lỗi chi tiết khi hết lượt; mặc định thử lại mãi, không đặt `failed_at`. |
| `modules/payment/payment.service.spec.ts` | Dùng lại link còn hạn; nội dung chuyển khoản tối đa 9 ký tự; huỷ link thừa khi request song song thắng; huỷ link cũ khi đơn đổi số tiền; webhook và đối soát cho cùng mã sự kiện, cùng mã băm; không gọi PayOS cho đơn đã đóng; đơn bị đóng trong lúc chờ PayOS thì 409 và huỷ link mới; đóng đơn huỷ mọi link mở; PayOS lỗi khi huỷ không làm hỏng việc đóng đơn; mã đơn sai định dạng; webhook sai chữ ký; đổi webhook thành giao dịch theo `orderCode` và giờ Việt Nam; giao dịch không thành công vào xem lại; `parsePayosDate`. |
| `modules/payment/payment.repository.spec.ts` | `validatePayosTransaction`: nhận tiền cho link `PENDING` và `EXPIRED`; lỗi từ PayOS được xét trước; chặn `SUCCESS`, `FAILED`; chặn lệch số tiền. |
| `modules/payment/payment-request-id.spec.ts` | Request ID được lưu cùng outbox trong transaction webhook. |
| `modules/payment/payment-reconciliation.worker.spec.ts` | Ghi tiền về qua đúng đường của webhook; link `CANCELLED`, `EXPIRED`, `PENDING` không có tiền thì chỉ ghi trạng thái; một link lỗi không chặn link khác; chỉ hỏi payment đã qua 2 phút và trong 24 giờ. |
| `modules/payment/payos-signature.spec.ts` | Chuỗi ký như SDK PayOS (sắp khoá, `null` thành rỗng, mảng JSON); yêu cầu tạo link ký đúng 5 trường; chỉ nhận chữ ký khớp với đúng dữ liệu và khoá. |
| `modules/payment/refund.service.spec.ts` | Chỉ nhân viên xem và chốt; ghi người chốt và ghi chú đã cắt khoảng trắng; 409 và 404; mở hồ sơ từ sự kiện Canteen; sự kiện trùng không ném lỗi; message sai định dạng và payment không tồn tại vào `.dead`. |
| `modules/payment/payment.concurrency.spec.ts` | Cần PostgreSQL thật: mỗi lần chạy tạo một database tạm, chạy migration, rồi xoá. 12 tình huống ở mục 12. |
| `modules/rabbitmq/rabbitmq-consumer.spec.ts` | Xử lý xong mới `ack`; lỗi tạm thì chép sang `.retry` (TTL 5 giây) rồi mới `ack`; message hỏng và nội dung không phải JSON vào `.dead`; không lưu được bản retry thì trả message về queue. |
| `modules/rabbitmq/rabbitmq-channel-lifecycle-v2.spec.ts` | Kênh phát `error` hoặc `close` thì mất trạng thái sẵn sàng và đóng kết nối. |
| `modules/rabbitmq/rabbitmq-request-id.spec.ts` | Request ID đi trong header AMQP. |

Chạy test tranh chấp với một PostgreSQL tạm, không đụng dữ liệu dev:

```bash
docker run -d --rm --name payment-test-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test postgres:17-alpine
PAYMENT_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres npx jest payment.concurrency
docker rm -f payment-test-pg
```

Chưa có spec cho `gateway-signature.service.ts`, `payos.client.ts`, `payment-expiry.worker.ts`, `canteen-unapplied.consumer.ts` và `health.service.ts`.

## 14. Lưu ý đã thấy khi đọc code

- **Giá trị cũ còn sót, không còn được ghi:**
  - `main.ts` còn `rawBody: true` dù không chỗ nào đọc body thô. Chữ ký PayOS tính trên các trường của `data`, không tính trên byte gốc.
  - Trạng thái payment `FAILED`, `REVIEW_REQUIRED`; cột `payments.review_reason` (luôn `null`); cột `webhook_receipts.signature_timestamp`.
  - Trạng thái biên nhận `DUPLICATE`, `REJECTED`.
  - Chúng vẫn nằm trong CHECK và enum. Trạng thái "cần xem lại" hiện nằm ở `webhook_receipts.status` và `refund_cases`.
- **Outbox gửi mọi sự kiện vào `canteen.payment.succeeded.v1`, bất kể `event_type`.** Hiện chỉ có một loại sự kiện. Thêm loại mới thì phải định tuyến theo `event_type`.
- **Queue `canteen.payment.succeeded.v1.dlq` không ai dùng.** `publish` khai báo nó, nhưng queue chính không dead-letter sang đó, và Canteen dùng `.retry`/`.dead`. Queue rỗng, vô hại.
- **Consumer thử lại không giới hạn (cố ý).** Mục đích là không mất hồ sơ hoàn tiền. Hệ quả: một message gặp lỗi kéo dài (ví dụ database Payment hỏng lâu) quay vòng mỗi 5 giây; theo dõi log `rabbitmq.message.failed`.
- **Readiness không đúng mô tả chung trong CLAUDE.md** (`{ status: 'error', service, dependencies }` khi lỗi, `status: 'ok'` khi tốt):
  - Lỗi: client nhận 503 `INTERNAL_ERROR` kèm `errorId`. Phụ thuộc nào hỏng chỉ có trong log, ở `exception.message`.
  - Tốt: trả `status: 'ready'`.
- **Lỗi chữ ký Gateway trả `code: 'UNAUTHORIZED'`,** không phải mã trong danh mục.
- **Chữ ký Gateway không chặn phát lại (biến thể có chủ đích).** Trong 5 phút, một request đã ký có thể bị gửi lại y nguyên. Các thao tác ghi đều không gây hại khi lặp:
  - tạo link: trả lại link đang có;
  - đóng đơn: lần hai không đổi gì;
  - chốt hồ sơ: lần hai nhận 409.
- **`history` chỉ trả payment của chính người gọi, kể cả admin.** Admin xem payment người khác qua `orders/:orderId` hoặc `payments/:paymentId`.
- **Danh sách hồ sơ hoàn tiền không có thông tin người.** `resolvedBy` là id người dùng thô; Gateway không gắn thông tin người như các danh sách khác.
- **Giao dịch thử PayOS gửi lúc đăng ký webhook mở một hồ sơ hoàn tiền** khi giao dịch đó có `code` là `"00"` (vì `orderCode` lạ). Chốt `DISMISSED` (PAYMENT.md mục 9.1).
- **`health.controller.ts` không có chú thích lớp,** trong khi quy ước chung là controller nào cũng có.

## 15. Khi cần thay đổi

- **Thêm route:**
  1. Thêm vào controller. Route nằm trong `PaymentController` hoặc `RefundController` thì đã có `GatewayAuthGuard`; route ngoài hai lớp đó là công khai.
  2. Nếu route ghi dữ liệu theo nội dung (đơn, số tiền, kết quả), thêm ngữ cảnh ký:
     - thêm hàm vào `payment-request-context.ts` ở cả Payment và Gateway;
     - thêm nhánh trong `GatewayAuthGuard.requestContext`;
     - thêm ca vào `gateway-auth.guard.spec.ts`.
  3. Thêm route ở Gateway (`gateway/src/modules/payment/`).
- **Thêm lỗi nghiệp vụ:** thêm mã vào `error-codes.ts`, ném `new AppException('MÃ')`. Lỗi PayOS và lỗi database không bọc lại.
- **Đổi đường ghi tiền** (`recordPayosTransaction`, `processPayosTransaction`, `createOrReuse`, `closeOrder`):
  - Giữ nguyên cách tính mã sự kiện và mã băm cho cả webhook lẫn đối soát.
  - Chạy `payment.concurrency.spec.ts` với PostgreSQL thật.
  - Cập nhật PAYMENT.md.
- **Đổi trạng thái payment ngoài webhook:** luôn dùng `UPDATE ... WHERE status IN ('PENDING','EXPIRED')`, hoặc khoá dòng trước khi đọc. Đọc không khoá rồi ghi là lỗi lost update đã từng xảy ra.
- **Thêm loại sự kiện hoặc queue:**
  - Đặt tên `<service nhận>.<loại sự kiện>`.
  - Định tuyến theo `event_type` trong `OutboxPublisher`.
  - Tham số khai báo queue phải khớp giữa hai bên; sửa cả bên Canteen.
- **Đổi bảng:** làm theo `auth/FILES.md` mục 13: migration mới, entity khai báo đủ ràng buộc với đúng tên, kiểm drift.
- **Đổi `PAYMENT_CODE_PREFIX`:** nội dung chuyển khoản vẫn là 9 ký tự, tiền tố dài thì phần số ngắn lại.
- **Đổi file công cụ hoặc lớp database:** đây là bản sao của todo và auth; sửa ở một nơi thì sửa cả các nơi kia.
