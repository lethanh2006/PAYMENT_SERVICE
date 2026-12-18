import { HttpException, type HttpStatus } from '@nestjs/common';

import { type ErrorCode, ERRORS } from './error-codes';

/** Một mục của `ERRORS`; thông báo cần dữ liệu thì là hàm nhận tham số. */
export interface ErrorDefinition {
  status: HttpStatus;
  message: string | ((params: never) => string);
}

type MessageParams<C extends ErrorCode> =
  (typeof ERRORS)[C]['message'] extends (params: infer P) => string
    ? [params: P]
    : [];

function messageOf(code: ErrorCode, params: unknown): string {
  const { message } = ERRORS[code] as ErrorDefinition;
  return typeof message === 'function' ? message(params as never) : message;
}

/**
 * Lỗi nghiệp vụ trả cho client. Status và thông báo lấy từ `ERRORS` theo mã nên một mã luôn ra
 * cùng một status; bộ lọc lỗi chung đọc `code` và trả `{ statusCode, code, message, requestId }`.
 */
export class AppException<
  C extends ErrorCode = ErrorCode,
> extends HttpException {
  constructor(
    readonly code: C,
    ...[params]: MessageParams<C>
  ) {
    super(
      { code, message: messageOf(code, params) },
      (ERRORS[code] as ErrorDefinition).status,
    );
  }
}
