// 可执行错误（宿主契约的**唯一强制件**）
//
// 设计原则（业主拍板：只做“错误有反馈”）：
//   · 宿主执行错了 → 返回一条**能自己改对**的错误：为什么错、正确怎么调。
//   · 不再做契约版本协商 / 合规面板；错误本身就是协议文档。
//
// 纪律（tests/agent-spaces.test.mjs + verify.mjs 强制）：
//   每个 code 必须同时给 error / hint / example，缺一个就红 —— 否则以后新增错误码
//   又会退化成“你错了”的黑话，宿主没法自纠。
//
// 为什么错误要有 example：真正会读它的是 LLM 驱动的宿主，一条可直接照抄的调用
// 比十行解释管用；写死代码的宿主至少能在自己日志里看到同一句。

export const FAIL_CODES = {
  NOT_REGISTERED: {
    status: 401,
    error: '写入需要一个已注册的宿主密钥',
    hint: '本机 API 不再接受无身份写入。请让业主在面板「宿主」页登记本程序，取回 key 后放进请求头。',
    example: "curl -X POST http://127.0.0.1:7999/api/write -H 'Authorization: Bearer mek_<宿主名>_<key>' -H 'content-type: application/json' -d '{\"space\":\"private\",\"title\":\"标题\",\"body\":\"正文\"}'",
  },
  KEY_REVOKED: {
    status: 401,
    error: '这个宿主密钥已被撤销',
    hint: '密钥被业主撤销后立即失效。请重新登记（旧密钥不能复用），再替换本程序的配置。',
    example: '面板「宿主」页 → 该宿主 → 重新发 key（旧 key 作废）',
  },
  SPACE_DENIED: {
    status: 403,
    error: '该宿主没有写入公共空间的授权（或内容类型不允许进公共）',
    hint: 'space=public 需要该宿主被授予 publicWrite，且 kind 只能是 skill / knowledge / core；日常沉淀请用 space=private。',
    example: '{ "space": "private", "kind": "content", "title": "…", "body": "…" }',
  },
  SPACE_AMBIGUOUS: {
    status: 409,
    error: 'path 在多个空间都存在，无法确定操作哪一个',
    hint: '用 space=<空间> 明确指定；空间名用宿主名（如 chatbot）或 public。',
    example: 'POST /api/audit/approve?space=chatbot&path=10-Skills/x.md',
  },
  SPACE_READ_ONLY: {
    status: 403,
    error: '「全部」是只读聚合视图，不能在这里写入或审批',
    hint: '先在顶部切换到一个具体空间（公共或某个宿主），再执行操作。',
    example: 'GET /api/cards?space=public  然后  POST /api/audit/approve?space=public&path=…',
  },
  CARD_NOT_FOUND: {
    status: 404,
    error: '要提交的卡片不在这个空间里',
    hint: 'path 必须来自该空间的卡片列表；「全部」视图里的卡片要先切到它所属的空间再提交。',
    example: 'POST /api/promote { "space": "chatbot", "path": "10-Skills/x.md" }',
  },
  AGENT_EXISTS: {
    status: 409,
    error: '这个宿主名已经登记过',
    hint: '宿主名唯一。撤销旧登记（旧 key 会同时失效）后再重新登记，或直接给它换发新 key。',
    example: 'DELETE /api/agents?name=chatbot  然后  POST /api/agents {\"name\":\"chatbot\"}',
  },
  AGENT_NAME_INVALID: {
    status: 400,
    error: '宿主名不合法',
    hint: '宿主名会被用作目录名与卡片署名：只能是小写字母/数字/点/下划线/连字符，2–40 位，且以字母或数字开头。',
    example: '{ "name": "autokill-purge" }',
  },
  AGENT_NOT_FOUND: {
    status: 404,
    error: '没有这个宿主',
    hint: '用 GET /api/agents 看已登记列表。',
    example: 'GET /api/agents',
  },
  OWNER_ONLY: {
    status: 403,
    error: '这个操作只能由业主在面板里做',
    hint: '登记宿主 / 撤销 / 改授权属于业主操作（面板）。宿主的密钥由面板一次性发放，不能自我登记。',
    example: '面板 →「宿主」→ 登记（或 CLI: dsh-memory agent add <名字>）',
  },
  AGENT_FORBIDDEN: {
    status: 403,
    error: '宿主不能用这个管理接口',
    hint: '删除 / 合并 / 导入 / 回收站 / 批量处置 / 技能同步属于业主操作，宿主只能写自己的内容（/write、/upsert、/card/revise）。',
    example: 'POST /api/write { "space": "private", "title": "…", "body": "…" }',
  },
  AUDIT_OWNER_ONLY: {
    status: 403,
    error: '审批（通过/驳回）只能由业主执行',
    hint: '宿主不能自己批卡：私有空间由 space=private 直接写入；要进公共空间，写完等业主在审核中心批。',
    example: 'POST /api/write {\"space\":\"private\",…}',
  },
}

/**
 * 组装错误响应体（api.js 的 fail() 只负责发出去）。
 * @param {string} code   FAIL_CODES 的键
 * @param {object} extra  追加字段（path / space / 实际生效值等）
 */
export function errorPayload(code, extra = {}) {
  const spec = FAIL_CODES[code] || {
    status: 400,
    error: code,
    hint: '未知错误码：这是服务端自身的 bug，请把这条响应原文反馈给维护者。',
    example: '',
  }
  return {
    status: Number(spec.status) || 400,
    body: {
      ok: false,
      code,
      error: spec.error,
      hint: spec.hint,
      example: spec.example,
      ...extra,
    },
  }
}
