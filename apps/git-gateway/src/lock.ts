/**
 * 项目互斥锁（设计 T4.4）：进程内、按项目、先到先得，带等待超时。gateway 单实例单写者，所以进程内锁即全局锁。
 *
 * 所有写引用的操作都在锁内：推送（pre-receive 回调时取锁，http-backend 进程退出时释放）、初始化、新建版本分支、
 * 申请冻结、定稿事务、恢复、gc。等待超时抛 LockTimeoutError（对外 repo_busy）。
 *
 * 另记录每个项目「可能写引用的在途 Git 子进程」数（推送会话 + 平台自己的写引用命令），
 * 恢复流程据此判断能否安全删除残留的 *.lock（设计 T6c 恢复第 1 步）。
 */

export class LockTimeoutError extends Error {
  constructor(readonly projectId: string) {
    super(`project ${projectId} lock wait timed out`);
  }
}

type Waiter = { grant: () => void; timer: NodeJS.Timeout | null };
type Slot = { held: boolean; waiters: Waiter[] };

export class ProjectLocks {
  private slots = new Map<string, Slot>();
  private writers = new Map<string, number>();

  /** 取锁；返回释放函数（重复调用无副作用）。 */
  acquire(projectId: string, timeoutMs: number): Promise<() => void> {
    let slot = this.slots.get(projectId);
    if (!slot) {
      slot = { held: false, waiters: [] };
      this.slots.set(projectId, slot);
    }
    const s = slot;
    const makeRelease = () => {
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const next = s.waiters.shift();
        if (next) {
          if (next.timer) clearTimeout(next.timer);
          next.grant();
        } else {
          s.held = false;
          this.slots.delete(projectId);
        }
      };
    };
    if (!s.held) {
      s.held = true;
      return Promise.resolve(makeRelease());
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { grant: () => resolve(makeRelease()), timer: null };
      waiter.timer = setTimeout(() => {
        const i = s.waiters.indexOf(waiter);
        if (i >= 0) s.waiters.splice(i, 1);
        reject(new LockTimeoutError(projectId));
      }, timeoutMs);
      s.waiters.push(waiter);
    });
  }

  async withLock<T>(projectId: string, timeoutMs: number, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(projectId, timeoutMs);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  isHeld(projectId: string): boolean {
    return this.slots.get(projectId)?.held ?? false;
  }

  /** 登记一个可能写引用的在途子进程；返回注销函数。 */
  trackWriter(projectId: string): () => void {
    this.writers.set(projectId, (this.writers.get(projectId) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = (this.writers.get(projectId) ?? 1) - 1;
      if (n <= 0) this.writers.delete(projectId);
      else this.writers.set(projectId, n);
    };
  }

  writerCount(projectId: string): number {
    return this.writers.get(projectId) ?? 0;
  }
}
