import { GATEWAY_ERROR_STATUS, type GatewayError, type GatewayErrorCode } from "@prd-lab/core";

/** 业务失败：对外 `{ error_code, message, details? }`，HTTP 状态取契约 GATEWAY_ERROR_STATUS。 */
export class GatewayFail extends Error {
  constructor(
    readonly code: GatewayErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }

  get status(): number {
    return GATEWAY_ERROR_STATUS[this.code];
  }

  toBody(): GatewayError {
    return this.details ? { error_code: this.code, message: this.message, details: this.details } : { error_code: this.code, message: this.message };
  }
}

export const MSG = {
  repoBusy: "正在处理其他操作，请稍后重试",
  behindTarget: "正式内容已更新，请同步后再申请",
  maintContaminated: "订正里混入了新版本内容，请基于本系列定稿重新整理后再申请",
  pending: "已申请定稿，撤回后再改",
  finalizing: "版本正在定稿处理中，请稍后再试",
  notDraft: "版本不是草稿状态",
  stateChanged: "版本状态已变化，请刷新后重试",
  repoNotReady: "项目仓库尚未就绪或已暂停写入",
  interrupted: "定稿过程中断，未生效，请重新申请",
} as const;

/**
 * collab_final_attempts.fail_reason 的存储格式：`<GatewayErrorCode>: <说明>`。
 * 主站显示时可用 parseFailReason 拆出错误码与说明；版本卡上的 last_reason 只存说明。
 */
export function formatFailReason(code: GatewayErrorCode, message: string): string {
  return `${code}: ${message}`;
}

export function parseFailReason(raw: string | null): { code: GatewayErrorCode; message: string } {
  if (raw) {
    const i = raw.indexOf(": ");
    const code = i > 0 ? raw.slice(0, i) : "";
    if (code in GATEWAY_ERROR_STATUS) return { code: code as GatewayErrorCode, message: raw.slice(i + 2) };
  }
  return { code: "internal_error", message: raw ?? "" };
}
