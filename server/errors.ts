/** 带 HTTP 语义的领域错误 / 请求错误。错误响应统一为 {code, msg, data: null}。 */

export class HttpError extends Error {
  readonly status: number;
  /** 业务错误码：与 HTTP 状态一致（如 404），或更细的字符串码；响应 code 字段沿用 HTTP 状态。 */
  readonly errorCode: string;
  readonly details?: unknown;

  constructor(status: number, message: string, errorCode?: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.errorCode = errorCode ?? `E${status}`;
    this.details = details;
  }
}

export function badRequest(message: string, details?: unknown): HttpError {
  return new HttpError(400, message, 'BAD_REQUEST', details);
}

export function unauthorized(message = '未授权'): HttpError {
  return new HttpError(401, message, 'UNAUTHORIZED');
}

export function forbidden(message = '当前配置不允许该操作'): HttpError {
  return new HttpError(403, message, 'FORBIDDEN');
}

export function notFound(message = '资源不存在'): HttpError {
  return new HttpError(404, message, 'NOT_FOUND');
}

export function conflict(message: string): HttpError {
  return new HttpError(409, message, 'CONFLICT');
}

export function tooManyRequests(message: string): HttpError {
  return new HttpError(429, message, 'TOO_MANY_REQUESTS');
}

export function serviceUnavailable(message: string): HttpError {
  return new HttpError(503, message, 'SERVICE_UNAVAILABLE');
}
