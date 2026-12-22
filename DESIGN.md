# 设计说明

## 总体架构

浏览器单页应用（`frontend`，Vue 3）通过 `/api` 访问本机服务（`backend`，Node.js 22 + Express）。数据放在本机 SQLite 文件 `backend/data/ikqa.db`。问答、解析、脱敏、权限判断都在后端完成，浏览器不保存材料正文以外的密钥。

```text
frontend  Vue 路由与页面
    |
    |  /api  JSON、文件上传
    v
backend
  接入与版本  口径台账  检索问答  汇报  统计  审计  开放接口
    |
    v
SQLite（材料、口径、问答流水、审计哈希链、冻结结论）
```

检索仍在本机完成。配置了兼容 OpenAI 的模型后，上传文件会先脱敏，再蒸馏成带出处的知识点；模型只根据这些要点写综合回答。回答里的数字和代号必须能在依据中找到，否则退回原文摘录。

## 模块

| 模块 | 职责 |
| --- | --- |
| 知识接入 | 解析 docx、pdf、xlsx、txt、csv、html，抓取公网网页，在线录入和批量 JSON |
| 版本与合并 | 新版本追加，旧版本只读；修订中、下线、合并 |
| 脱敏 | 入库前处理手机号、身份证、邮箱、银行卡、固定电话和标注姓名 |
| 口径台账 | 定义、范围、生效区间、变更说明；按业务时点选版 |
| 问答 | 关键词检索、多轮追问、出处、冲突并列、拒答 |
| 汇报 | 实时检索生成一页材料，可发布为冻结结论 |
| 统计 | 提问量、命中、高频问题、覆盖率，口径本身也可版本化 |
| 权限审计 | 四级角色；审计和问答流水只插入，并用哈希链校验 |
| 开放接口 | 模拟邮件/即时消息/办公待办，以及外部入库 |

## 权限

| 角色 | 公开 | 内部 | 受限 | 入库与口径 | 审计与评测 | 用户与备份 |
| --- | --- | --- | --- | --- | --- | --- |
| 业务人员 | 是 | 否 | 否 | 否 | 否 | 否 |
| 分析人员 | 是 | 是 | 否 | 否 | 否 | 否 |
| 知识管理员 | 是 | 是 | 是 | 是 | 是 | 否 |
| 系统管理员 | 是 | 是 | 是 | 是 | 是 | 是 |

不可见材料的详情接口返回「资源不存在或无权访问」，列表和检索都不出现。问答若只在不可见材料里命中，用户看到的句子与「库内没有」相同；审计记「问答越权拦截」并保留材料编号。

## 数据字典

知识条目指状态为有效或修订中的材料。已下线、已合并不计，历史版本不另计一条。

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| users | username, role, status | 角色见上表，停用后不能登录 |
| materials | category, level, status, current_version_id, merged_into_id | 分类：制度流程、业务口径、数据表、会议纪要、项目文档、产品资料、其他。级别：public、internal、confidential。状态：active、revising、offline、merged |
| material_versions | version_no, content, change_note, is_current, desense_count | 正文已脱敏。同一材料只有一个当前版本 |
| chunks | version_id, seq, location, content | 出处位置，如「第 3 段」「表 1 第 2 行」 |
| calibers / caliber_versions | code, definition, scope, effective_from, effective_to | 区间闭区间。新版本生效日前一天自动结束上一版 |
| conversations / messages | role, content, meta | 多轮上下文。meta 只含用户可见结果 |
| qa_records | outcome, public_outcome, citations, prev_hash, row_hash | 只插入。outcome 为 hit、low_confidence、miss、denied |
| audit_logs | action, detail, prev_hash, row_hash | 只插入。detail 不写原文和口令 |
| stat_definitions | code, version_no, definition, params, effective_from | 命中阈值放在 params |
| reports | body, citation_versions | 生成当时的全文。版本变化后标记过期，不自动改写 |
| conclusions | body, snapshot, audience | 禁止更新和删除 |
| notifications / api_clients | channel, key_hash | 外部通知只模拟落库。密钥只存哈希 |
| eval_runs | total, passed, accuracy | 评测摘要。明细不进入提问量 |

## 关键流程

### 材料版本

入库生成 v1 并标为当前版本。更新必须填写留痕，旧版本 `is_current` 置 0，新版本成为检索对象。修订中状态仍使用当前有效版本，回答里会说明「不引用未发布内容」。下线和合并后退出检索，也不再计入条目数。合并到更低密级会被拒绝。

相似判断使用正文三字片的 Jaccard 系数，达到 0.42 先返回候选，调用方确认后才写入。

### 口径适用

业务时点来自页面选择，其次从问句里的日期提取，最后用当天。只取 `生效起 <= 时点 <= 生效止` 的版本。问句出现「历史、对比、变更、版本」时，才把其他版本一并作为历史定义出示。时点落在空隙里时提示没有生效口径，不用相邻版本填补。

材料正文没有自己的生效区间，检索始终用当前有效版本。因此问 2024 年的审批时限时，台账给出当时的 10 个工作日，现行条文里的 5 个工作日也会被引用，并写入差异提示。

### 问答

1. 对问句和上一问（仅当本问像追问）建词。词来自语料里真实出现、且被问句包含的短语，优先保留 4 字及以上。
2. 只在可见的当前版本段落和适用口径上打分。分数是命中关键词占比。
3. 达到当前统计口径的命中阈值（初始 0.60，且关键词足够具体）才形成引用答案。0.34 到阈值之间标低置信，并声明不能直接当结论。
4. 可见范围没有命中、不可见范围有命中：记 denied，用户文句与 miss 相同。
5. 用「是指 / 时限为 / 代号为」抽出表述。同一事项出现不同取值时并列，不挑选。
6. 问句要数字但摘录里没有数字时，写明数据缺口，不补 0 或其他默认值。

### 统计口径

命中率 = 命中数 / 提问量。低置信、未查到、越权都不算命中。管理员能看到越权单列，普通用户界面把越权并入「未查询到相关知识点」，分子分母不变。覆盖率的分母是当前用户可见条目，避免用不可见条目的数量暗示其存在。统计口径变更追加新版本，旧定义保留。

### 备份

管理员使用 SQLite `VACUUM INTO` 生成一致备份；失败时在检查点后复制文件。恢复会关闭库、替换文件并重新打开，然后在新库写入一条恢复审计。

## 接口

业务接口均需 `Authorization: Bearer <登录令牌>`，返回 `{ ok, data }` 或 `{ ok:false, error }`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | /api/auth/login | 登录 |
| GET | /api/materials | 按分类、级别、状态、标题筛选 |
| POST | /api/materials | 在线录入。相似时 `needConfirm` |
| POST | /api/materials/upload | 文件入库 |
| POST | /api/materials/webpage | 抓取公网页面后入库 |
| POST | /api/materials/batch | 最多 30 条 |
| POST | /api/materials/:id/versions | 追加版本 |
| POST | /api/materials/:id/status | active / revising / offline |
| POST | /api/materials/:id/merge | redirect 或 as_version |
| GET/POST | /api/calibers | 查询和新建 |
| POST | /api/calibers/:id/versions | 追加口径版本 |
| POST | /api/qa/ask | 提问，可带 conversationId 与 businessDate |
| GET | /api/stats | 统计。`/export` 为 CSV |
| POST | /api/reports | 实时生成汇报 |
| POST | /api/reports/:id/publish | 冻结为历史结论 |
| GET | /api/audit | 审计。`/verify` 重算哈希链 |
| POST | /api/eval/run | 运行评测集 |
| POST | /api/system/backup | 备份。restore 恢复 |

开放接口使用请求头 `X-Api-Key`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/open/v1/health | 探活 |
| POST | /api/open/v1/notifications | body: channel(mail/im/oa), title, body, to。只落库，状态 simulated |
| POST | /api/open/v1/materials | 外部入库，先脱敏 |

没有删除材料、审计、问答流水或已发布结论的接口。数据库触发器会拒绝对应的 UPDATE 和 DELETE。

## 质量与性能

评测集 12 条，覆盖旧口径、新口径、冲突并列、现行版本、追问、无依据、越权不泄露、低置信和带出处的数字。准确率 = 通过条数 / 12。运行评测不写入问答流水。

演示数据在千段以内，单次提问是内存打分，本机响应在 1 秒内。这是演示承诺，不是生产容量承诺。正式扩容时应把段落索引换成可增量的检索结构，阈值和评测集仍沿用现在的口径定义。
