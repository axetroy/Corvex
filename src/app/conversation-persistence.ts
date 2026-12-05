/**
 * 轮次落盘闸门：把「保存本轮工作区改动」收敛成一次可重试、与取消解耦的操作。
 *
 * 取消只应中止模型循环，不应该让已经写进工作区的改动丢失，因此这里从不把取消信号
 * 交给 git 操作——一次保存最坏耗时是它内部每条 git 命令超时之和。保存成功之后不再重复
 * 执行，否则「无改动」分支会再造一个空检查点，把该轮真实的检查点覆盖掉；保存失败则不
 * 缓存结论，调用方可以在收尾阶段再试一次。
 */
export class TurnPersistence {
  private saved = false;
  private inFlight: Promise<boolean> | undefined;

  constructor(private readonly save: () => Promise<boolean>) {}

  /**
   * 已保存则直接返回成功；并发调用复用同一次保存，避免提交出两个检查点。
   *
   * 保存抛错一律按失败返回：闸门只回答「存住了没有」，不能把 git 异常升级成调用方的
   * 新错误——调用方抛出时往往正在传播模型或验收的原始错误，这里再抛会把它覆盖掉。
   */
  async ensure(): Promise<boolean> {
    if (this.saved) return true;
    this.inFlight ??= this.attempt()
      .then((saved) => {
        this.saved = saved;
        return saved;
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    return this.inFlight;
  }

  /** 保存本身抛错（含同步抛错）一律折算成「未保存」。 */
  private async attempt(): Promise<boolean> {
    try {
      return await this.save();
    } catch {
      return false;
    }
  }
}
