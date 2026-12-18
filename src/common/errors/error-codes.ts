import { HttpStatus } from '@nestjs/common';

import type { ErrorDefinition } from './app.exception';

/**
 * Mọi lỗi nghiệp vụ Payment trả cho client. Client rẽ nhánh theo mã; câu thông báo chỉ để hiển thị
 * và đổi được mà không ảnh hưởng client. Lỗi khi gọi PayOS (502, 503) không nằm ở đây: đó là lỗi
 * hạ tầng, bộ lọc lỗi ghi log và trả INTERNAL_ERROR.
 */
export const ERRORS = {
  AUTH_REQUIRED: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Thiếu thông tin định danh người dùng',
  },
  AUTH_PAYLOAD_INVALID: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Thông tin định danh không hợp lệ',
  },

  ORDER_ID_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'orderId không hợp lệ',
  },
  ORDER_PAYMENT_CLOSED: {
    status: HttpStatus.CONFLICT,
    message: 'Đơn hàng không còn nhận thanh toán online',
  },
  PAYMENT_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: 'Không tìm thấy giao dịch thanh toán',
  },
  ORDER_PAYMENT_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: 'Đơn hàng chưa có giao dịch thanh toán',
  },
  PAYMENT_USER_UNKNOWN: {
    status: HttpStatus.FORBIDDEN,
    message: 'Không xác định được người dùng thanh toán',
  },
  PAYMENT_CREATE_FORBIDDEN: {
    status: HttpStatus.FORBIDDEN,
    message: 'Bạn không có quyền tạo thanh toán cho đơn hàng này',
  },
  PAYMENT_READ_FORBIDDEN: {
    status: HttpStatus.FORBIDDEN,
    message: 'Bạn không có quyền xem thanh toán này',
  },

  PAYOS_SIGNATURE_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Chữ ký PayOS không hợp lệ',
  },
  PAYOS_ORDER_CODE_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'orderCode PayOS không hợp lệ',
  },
  PAYOS_AMOUNT_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Số tiền PayOS không hợp lệ',
  },

  REFUND_CASE_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: 'Không tìm thấy hồ sơ hoàn tiền',
  },
  REFUND_ALREADY_RESOLVED: {
    status: HttpStatus.CONFLICT,
    message: ({ status }: { status: string }) =>
      `Hồ sơ đã được chốt ${status} trước đó`,
  },
  REFUND_FORBIDDEN: {
    status: HttpStatus.FORBIDDEN,
    message: 'Chỉ admin, quản lý hoặc thu ngân được xử lý hoàn tiền',
  },
} satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERRORS;
