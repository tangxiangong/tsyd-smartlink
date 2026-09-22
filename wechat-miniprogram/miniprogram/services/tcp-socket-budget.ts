/** WeChat permits at most 20 TCP socket creations in a rolling five minutes.
 * Keep four slots available for provisioning and authenticated connections.
 * https://developers.weixin.qq.com/miniprogram/dev/api/network/tcp/wx.createTCPSocket.html
 */
const WINDOW_MS = 5 * 60_000;

export class TcpSocketBudgetError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`微信 TCP 连接额度暂不足，请在 ${Math.ceil(retryAfterMs / 1000)} 秒后重试，扫描将继续检查其余地址`);
    this.name = "TcpSocketBudgetError";
  }
}

export class TcpSocketBudget {
  private created: number[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  create<T>(factory: () => T, probe = false): T {
    const now = this.now();
    this.created = this.created.filter((time) => now - time < WINDOW_MS);
    const limit = probe ? 16 : 20;
    if (this.created.length >= limit) {
      throw new TcpSocketBudgetError(this.created[this.created.length - limit] + WINDOW_MS - now);
    }
    // Count even failed native calls conservatively; closing does not refund quota.
    this.created.push(now);
    return factory();
  }
}

export const tcpSocketBudget = new TcpSocketBudget();
