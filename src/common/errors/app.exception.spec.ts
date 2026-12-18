import { handleOriginHttpException } from '@nrapp/observability';

import { appLogger } from '../logging/logger';
import { AppException } from './app.exception';
import { ERRORS } from './error-codes';

describe('AppException', () => {
  it('lấy status và thông báo theo mã; bộ lọc lỗi trả mã cho client', () => {
    const error = new AppException('AUTH_REQUIRED');

    expect(error.getStatus()).toBe(ERRORS.AUTH_REQUIRED.status);
    expect(
      handleOriginHttpException(appLogger, error, { requestId: 'req-1' }).body,
    ).toEqual({
      statusCode: ERRORS.AUTH_REQUIRED.status,
      code: 'AUTH_REQUIRED',
      message: ERRORS.AUTH_REQUIRED.message,
      requestId: 'req-1',
    });
  });

  it('mọi mã là lỗi HTTP có thông báo', () => {
    for (const { status, message } of Object.values(ERRORS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
      expect(message).toBeTruthy();
    }
  });
});
