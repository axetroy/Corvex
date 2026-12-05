/**
 * 轮次落盘闸门：把「保存本轮工作区改动」收敛成一次可重试、与取消解耦的操作。
 *
 * 取消只应中止模型循环，不应该让已经写进工作区的改动丢失，因此这里从不把取消信号
 * 交给 git 操作——保存自身依赖每条 git 命令的超时。保存成功之后不再重复执行，
 * 否则「无改动」分支会再造一个空检查点，把该轮真实的检查点覆盖掉；失败则允许调用方
 * 在收尾阶段再试一次。
 */
export class TurnPersistence {
  private saved = false;
  private inFlight: Promise<boolean> | undefined;

  constructor(private readonly save: () => Promise<boolean>) {}

  /** 已保存则直接返回成功；并发调用复用同一次保存，避免提交出两个检查点。 */
  async ensure(): Promise<boolean> {
    if (this.saved) return true;
    this.inFlight ??= this.save()
      .then((saved) => {
        this.saved = saved;
        return saved;
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    return this.inFlight;
  }

  get persisted(): boolean {
    return this.saved;
  }
}
