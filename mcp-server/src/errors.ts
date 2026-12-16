/**
 * 统一错误映射：把 PMS 的 HTTP 错误归一成 agent 可判断的 kind + retryable + hint。
 * 对 403 的「数据范围」类错误做模糊化，避免泄露他人数据是否存在。
 */

export type ToolErrorKind =
  | 'config_error'
  | 'auth_required'
  | 'missing_permission'
  | 'not_found_or_no_access'
  | 'conflict'
  | 'validation'
  | 'rate_limited'
  | 'server_error'
  | 'upstream_unavailable';

export interface ToolErrorBody {
  kind: ToolErrorKind;
  retryable: boolean;
  hint: string;
  httpStatus: number | null;
  businessCode: string;
  upstreamMessage: string | null;
}

export interface ToolErrorEnvelope {
  ok: false;
  error: ToolErrorBody;
}

export class PmsHttpError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(status: number, payload: unknown, message: string) {
    super(message);
    this.name = 'PmsHttpError';
    this.status = status;
    this.payload = payload;
  }
}

export class PmsUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PmsUnreachableError';
  }
}

export class PmsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PmsConfigError';
  }
}

function messageOf(error: unknown): string {
  if (error instanceof PmsHttpError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 基于后端中文提示推导稳定的业务码。后端目前只返回 message，没有 code 字段。 */
function classifyConflict(message: string): { code: string; hint: string } {
  if (/尚未启动|未启动/.test(message)) {
    return { code: 'PROJECT_NOT_STARTED', hint: '项目尚未启动，任务进度与点检在此阶段不可写；先走启动确认流程。' };
  }
  if (/启动确认/.test(message)) {
    return { code: 'STARTUP_CONFIRMING', hint: '启动确认尚未完成，项目处于锁定状态；等确认结束后再操作。' };
  }
  if (/变更审批中|变更评审中|正在做.*变更/.test(message)) {
    return { code: 'CHANGE_REVIEWING', hint: '项目有变更正在审批，写操作被锁定；等审批结束后重试。' };
  }
  if (/终态|已中止|已完成归档|已归档/.test(message)) {
    return { code: 'PROJECT_TERMINAL', hint: '项目已到终态，不能直接写入；如需调整请走项目变更流程。' };
  }
  if (/锁定|不能直接修改|需发起.*变更/.test(message)) {
    return { code: 'PROJECT_LOCKED', hint: '当前项目结构已锁定，需发起项目变更并审批通过后才能修改。' };
  }
  if (/按角色顺序|按评审链路顺序|请先完成/.test(message)) {
    return { code: 'FLOW_SEQUENCE', hint: '审批链按顺序推进，只能处理当前待办节点。' };
  }
  if (/已存在|重复|已有审批结论/.test(message)) {
    return { code: 'DUPLICATE', hint: '目标已存在或已处理，请先读取最新状态再决定是否继续。' };
  }
  return { code: 'BUSINESS_CONFLICT', hint: '业务状态冲突，请先刷新相关对象的最新状态。' };
}

function classifyValidation(message: string): string {
  if (/请填写|必填|不能为空/.test(message)) return 'REQUIRED_FIELD_MISSING';
  if (/不是.*成员|不是.*评审人|不是.*通知/.test(message)) return 'INVALID_MEMBER';
  if (/日期/.test(message)) return 'INVALID_DATE';
  if (/范围|超出/.test(message)) return 'OUT_OF_RANGE';
  return 'VALIDATION_FAILED';
}

export function toToolError(error: unknown): ToolErrorEnvelope {
  if (error instanceof PmsConfigError) {
    return {
      ok: false,
      error: {
        kind: 'config_error',
        retryable: false,
        hint: error.message,
        httpStatus: null,
        businessCode: 'MCP_CONFIG_INVALID',
        upstreamMessage: null
      }
    };
  }

  if (error instanceof PmsUnreachableError) {
    return {
      ok: false,
      error: {
        kind: 'upstream_unavailable',
        retryable: true,
        hint: '无法连接 PMS 服务，请确认后端已启动且 PMS_API_BASE_URL 正确。',
        httpStatus: null,
        businessCode: 'UPSTREAM_UNREACHABLE',
        upstreamMessage: error.message
      }
    };
  }

  if (!(error instanceof PmsHttpError)) {
    return {
      ok: false,
      error: {
        kind: 'server_error',
        retryable: false,
        hint: '工具执行出现未预期错误。',
        httpStatus: null,
        businessCode: 'MCP_INTERNAL_ERROR',
        upstreamMessage: messageOf(error)
      }
    };
  }

  const status = error.status;
  const upstream = error.message;

  if (status === 401) {
    return {
      ok: false,
      error: {
        kind: 'auth_required',
        retryable: false,
        hint: 'PMS 拒绝了当前 Agent 令牌：请检查 PMS_MCP_TOKEN / PMS_SERVICE_TOKEN 是否有效、是否被吊销或过期。',
        httpStatus: 401,
        businessCode: 'UNAUTHENTICATED',
        upstreamMessage: upstream
      }
    };
  }

  if (status === 403) {
    // 权限缺失：后端提示包含「没有「xx」权限」；数据范围：提示包含「不在你的数据范围」。
    if (/没有「.+」权限/.test(upstream)) {
      return {
        ok: false,
        error: {
          kind: 'missing_permission',
          retryable: false,
          hint: '当前用户角色不具备该操作权限，请让有权限的同事执行，或在系统中调整角色权限。',
          httpStatus: 403,
          businessCode: 'MISSING_PERMISSION',
          upstreamMessage: upstream
        }
      };
    }
    return {
      ok: false,
      error: {
        kind: 'not_found_or_no_access',
        retryable: false,
        hint: '目标不存在或不在你的数据范围内。',
        httpStatus: 403,
        businessCode: 'OUT_OF_SCOPE',
        upstreamMessage: null
      }
    };
  }

  if (status === 404) {
    return {
      ok: false,
      error: {
        kind: 'not_found_or_no_access',
        retryable: false,
        hint: '目标不存在，或已被删除。',
        httpStatus: 404,
        businessCode: 'NOT_FOUND',
        upstreamMessage: upstream
      }
    };
  }

  if (status === 409) {
    const conflict = classifyConflict(upstream);
    return {
      ok: false,
      error: {
        kind: 'conflict',
        retryable: false,
        hint: conflict.hint,
        httpStatus: 409,
        businessCode: conflict.code,
        upstreamMessage: upstream
      }
    };
  }

  if (status === 429) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        retryable: true,
        hint: '操作过于频繁，请稍后再试。',
        httpStatus: 429,
        businessCode: 'RATE_LIMITED',
        upstreamMessage: upstream
      }
    };
  }

  if (status === 400 || status === 422) {
    return {
      ok: false,
      error: {
        kind: 'validation',
        retryable: false,
        hint: upstream || '请求参数校验失败，请修正后重试。',
        httpStatus: status,
        businessCode: classifyValidation(upstream),
        upstreamMessage: upstream
      }
    };
  }

  if (status >= 500) {
    return {
      ok: false,
      error: {
        kind: 'server_error',
        retryable: true,
        hint: 'PMS 服务内部错误，可稍后重试；若持续失败请联系管理员。',
        httpStatus: status,
        businessCode: 'UPSTREAM_SERVER_ERROR',
        upstreamMessage: upstream
      }
    };
  }

  return {
    ok: false,
    error: {
      kind: 'server_error',
      retryable: false,
      hint: 'PMS 返回了未识别的错误。',
      httpStatus: status,
      businessCode: 'UNEXPECTED_HTTP_STATUS',
      upstreamMessage: upstream
    }
  };
}
