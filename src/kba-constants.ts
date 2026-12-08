/**
 * 知识问答门禁的题库尺寸常量。
 *
 * 服务层、HTTP 校验与前端管理页共用，避免「服务层允许、HTTP 层拒绝」这类脱钩。
 * 本模块不依赖 Node 或浏览器 API，可安全地被前端 bundle 引入。
 */

/** 每次抽题数量。 */
export const kbaQuestionCount = 3;
/** 题库容量下限：至少能抽满一组。 */
export const minKbaQuestions = 3;
/** 题库容量上限：防止配置膨胀。 */
export const maxKbaQuestions = 50;
