---
description: 上完一节实测课后,生成"内部迭代向"诊断报告
argument-hint: "[session-id]"
---

# 课后报告 — 内部迭代诊断

## 数据范围

先确认获准使用的测试库或副本，显式设置 `DATABASE_PATH`。离线回归使用 [README 的临时库](../../README.md#离线开发与验证)。数据脚本只读，省略路径时默认打开工作目录下的开发库。按 `session.mode` 选择口径，报告和原始 JSON 仅保留在本地。

## 流程

1. **跑数据脚本**:`pnpm tsx scripts/lesson-report-data.ts $ARGUMENTS`(无参 = 最近一节)
2. **解析 stdout 里的 JSON**
3. **按下面"报告模板"生成 markdown**
4. **报告文件名**:`docs/lesson-reports/<YYYY-MM-DD>-<session.id 前 8 位>.md`
   - YYYY-MM-DD 用 `session.startTime` 转日期(不要用今天的日期)
   - 文件已存在则覆盖
5. **Write 工具写文件**;在对话里展开报告全文
6. **主动问**:"要不要拆成 TODO 加到 docs/TODO.md?"

## Realtime 课（真人课仅在获准使用数据时分析）

真人课在桌面 App 里上,数据在 `~/Library/Application Support/EduAgent/`,不在仓库开发库。不要直接读正在用的库:

1. 把 `eduagent.db*`(含 `-wal`/`-shm`)和 `logs/server.log` 复制到一个临时目录。
2. 用副本跑脚本:`DATABASE_PATH=<副本>/eduagent.db pnpm -s tsx scripts/lesson-report-data.ts <session-id>`。
3. Realtime 课没有 ASR,下面"问题诊断"里的"ASR 误识"换成读 `responses` / `responseStats`:被取消的回应(尤其 `emptyCancelled`)、`assessments`(静默评估回应,即 `kind` 为 `assess` 的行:`total` 总数、`failed` 失败数(未完成或报告解析不出结果,会重试一次),`results` 里 `correct` / `close` / `wrong` / `not_attempt` 各几次;老课没有这类行,全为 0。`total` / `completed` / `cancelled` / `emptyCancelled` 只统计老师回应,不含评估行和 `kind` 为 `late-reply` 的行(来得太晚、被应用取消的回应),可与旧课对比;评估行仍在 `responses` 列表里)、`nudges`(沉默提醒次数)、回复等待 `replyMs`(中位数、p90、最大值);再对照副本 `server.log` 里该 session 的 `child speech`、`response ended early`、`reply wait` 行。

Realtime 课还输出以下字段,不要把 `session.interactionCount` 当作孩子说话的次数:

- `childUtterances`:有可用判定的孩子语音段数,包括 `not_attempt`。只数已完成且结果可解析的评估回应,失败后重试的失败行不重复计;完全失败或早于评估回应留存的语音无法从此字段还原。
- `notAttempts`:判成「不算」的清单。`n` 是有效评估回应中的序号,`ts` 是回应保存时间,`targetId` 是孩子开口时绑定的屏幕目标,`heard` 是模型自述听到的内容。旧 `tools` 只有工具名时 `targetId` 为 `null`,不可从相邻换卡动作推测。
- `targetRuns`:按 `interaction_logs.model_calls.assessment.target_id` 对连续保存的作答分段。每段的 `targetId`、`startTurn` / `endTurn`(作答记录轮次)、`length`、`correct`、`cleared` 分别表示目标、起止轮次、作答数、正确数、是否在段内过关(课程卡看 `mastered`,练习题看正确作答)。目标改变或某条记录没有目标时断段;「不算」不进作答记录,因此不打断此处连续性。
- `responses[].tools`:换卡现在留作 `show_card(<课程卡 id>)`,未知卡或坏参数是 `show_card(?)`;评估留作 `record_assessment(<绑定目标 id>)`,无绑定仍是 `record_assessment`。`start_practice` / `end_sitting` 仍只有名字,多个工具逗号分隔。旧的无括号写法仍可读。

`interruptions` 逐条列出打断（自动、手动模式都有，原有课堂为 `null`）：

- `recorded=false`：没有记录，可能是旧课次或记录未写入，照写「没有打断记录」，不能写成没有打断。`recorded=true` 且 `events` 为空才是没有打断。
- `events[]`：`ts`、`target`（屏幕目标）、`teacher`（`speaking` 在说 / `preparing` 准备中）、`responses`（`n` 对应 `responses[].n`）、`trigger`（`speech_detected` 检测到说话声，可能是回声或噪声；`pause` 暂停；`unknown`）、`decision`（仅手动模式）、`speechMs`、`teacherStopped`、`answered`（`yes` 绑定这段话的回应播完，`partial` 没说完，`no` 直到下课没出声，`not_applicable`，`unknown`）、`answerNote`。`answered` 不判断答得对不对题。`unknown` 照写「未知」，不要推测。
- `summary` 各组合计都等于 `total`，手动模式的 `total` 含没有让老师停下的短重叠。`unlinkedCancelled` 或 `missing` 不为空时说明记录和事件对不上，要在报告里指出。

`turnQuality` 为 Realtime 的回合质量统计，原有课堂为 `null`：

- `englishLeading`：老师带文字的发言，第一个中文字前有至少 4 个英文单词的条数；全英文发言满足词数时也计入。`englishOnly`：没有中文字的发言条数。都不计告别和评估行。
- `repeatedShowCard`：相邻换卡回应展示同一卡的次数，中间有带文字的回应或其他工具则断开；静默空回应和评估行不打断。旧记录无卡片 id、含未知卡或没有可识别换卡时为 `null`，不能当作没有重复。
- `praiseMismatch` / `correctionMismatch` 对照已保存作答的判定与第一条完整回话，轮次见 `praiseMismatchTurns` / `correctionMismatchTurns`，对应 `interactions[].n`。先去掉满足 4 词规则的句首英文。缺判定的作答不计。
  - `praiseMismatch` 统计 close 或 wrong 却以“对”“很好”“太棒”开头的回话。排除“对，你是在说／试着说”。若 close 作答正是老师要求说的词首片段，也不计。看两次作答保存之间最后一条完成的老师发言，含换卡续答，跳过本次回话。缺少发言记录时仅参考同卡上一轮回话。问整词只答半个仍计。
  - `correctionMismatch` 统计 correct 却以“差一点”“不是”“很接近”开头的回话，允许前置“好”“嗯”，也识别过程播报后另起一句的“差一点”“很接近”。
- `selfNarration` 按老师发言统计过程播报，如“我听到了”“我先听一下”“我来想想”“我来切换”“我先……然后……”“我来帮你……然后……”。同条只计一次，排除评估和告别。普通教学邀请如“我们来说一遍”不计。
- `eval.agentBehavior.prematureClosingTurns` 列出目标词未全部过关时出现收尾话术的作答轮次，次数见 `prematureClosingCount`。包含句末“先停在这里”和“下次可以继续”。“先停在这里，给你一个小小记忆挑战”不触发前者。
- `stoppingTalk`：包含“先停”“待会儿”“等会儿”“下次我们”，且同一回应没有 show_card 的老师发言数，告别不计。
- `firstCues`：每张词卡首次 show_card 之后第一条带文字的老师发言是否含目标英文词，列表为 `{ cardId, modelled }`。出卡同一回应工具前的话不算新卡示范，未留存后续发言时为 false；对照本次哪些是新词判断 06 是否生效，不用它推断儿童发音。

重复话术在逐字比较前去掉满足同一 4 词规则的句首英文，保留中文主体；纯英文或无英文前缀的话保持原样。近似重复仍不匹配，用 `long_target_run` 看同词循环。新信号 `english_leading`（warn，条数大于 0）、`repeated_show_card`（info，次数大于 0）、`praise_mismatch`（warn，次数不少于 2）仅用于 Realtime。

Realtime 的 `eval.teachingLoop.stuckCardRuns` / `maxStuckRunLength`、`eval.agentBehavior.speechCardMismatches` / `speechCardMismatchCount` / `emptyActionTurns` 为 `null`,表示依赖 `actions` 的检测不适用,不能写成「检测为零,没有问题」。`coverage_gap`、`clear_rate_low`、`clear_rate_source_legacy`、`needs_review`、`teaching_loop_stuck` 只用于原有课堂,Realtime 的 `nextIterationSignals` 不输出它们。Realtime 改看 `long_target_run`(warn,连续同一目标作答不少于 6 次,值为最长段长度)和 `not_attempts`(info,值为「不算」条数);仅在达到阈值或有记录时出现。

副本日志另查 `battle started`(`elapsedMs`,不含暂停的已上课时长)和 `sitting end settled`(`waitedMs`、结束时在途评估数 `pending`、是否等到超时 `timedOut`、战斗开始后成功保存的作答 `battleAttempts`、其中 correct 数 `battleCorrect`、mastered 数 `battleMastered`，没有战斗时三项为 0),分别对应战斗事件和最终 `sitting-ended` 发出时刻。两条日志只含标识、时间、数量和布尔值,不含话术或转写。第一笔战斗作答可能是孩子最后一笔教学作答，因为计数从首张战斗卡提交时开始，而该作答的评估可能稍后才保存。

## 报告模板(必须包含这些 section)

### 标题与基本信息
```
# 课后报告 — <courseId> (YYYY-MM-DD)

session: <id 前 8 位>... · <时长> · <轮次>轮 · <input> in / <output> out
```

如 `session.ended === false`,在标题下加一行:`⚠️ 课程未正常结束(end_time 为空)`。
如 `eval.sessionHealth.endedGracefully === false`(即使 `ended === true`,因为 `touchLessonLog` 每轮都会刷 `end_time`),在标题下加一行:`⚠️ 课程非优雅结束(未收到 action:end,可能是关标签页/崩溃)`。
如 `anomalies.tokensCorrupted === true`,加一行:`⚠️ token_usage 解析失败,token 数字不可信`。
Realtime 基本信息使用 `tokens.realtime`。`complete=false` 表示用量不完整，`tokenPriceUsd=null` 时区分缺用量与缺费率，不能把估价写成实付或按零费用处理。同时列 `childUtterances` 语音段和 `interactionCount` 条已保存作答,不要把两种计数混称「轮次」。

### 词汇覆盖与掌握

如 `targetWords` 为空 → 跳过此节并标 "⚠️ 课程定义缺失,跳过词汇分析"。

否则用 markdown 表格,每个 targetWord 一行:

| 词 | 尝试次数 | 正确次数 | 本课过关 |
|---|---|---|---|

按 `eval.teachingLoop.words` 读取 `attempts`、`correct` 和 `cleared`，同时标注 `clearRateSource`。原有课堂区分 R-C 与历史回退，Realtime 依据已提交的模型过关判定。跟读正确、老师表扬、游戏命中和跨课累计星级各有含义。对话文本只作定位线索，不能从转写字面重算发音、独立回忆或掌握程度。

### 打断记录（仅 Realtime）

原样贴上 `interruptions.markdown`，不改数字，不补写「未知」。

### 问题诊断

对每条诊断**严格按"现象 → 根因猜测 → 迭代方向"三段式**。覆盖以下 4 类工程信号(每类不一定都有,但都要扫一遍):

1. **ASR 误识** — 看 `interactions[].user`,捞出明显不像学生本意的识别(中文谐音风马牛、英文随机词、把目标词识别成无关词)。
2. **明显的话术循环卡死** — 老师对同一对象连续 ≥3 轮重复几乎相同的话(逐字相似度高),状态没推进。**注意**:不要去评判"该不该这么教",只汇报"循环本身"这个工程现象。
3. **Token 异常**。原有课堂看 `anomalies.highAvgInput` 和 `tokens.llm.avgInputPerRound`，Realtime 看音频、文本、缓存与用量完整性。
4. **埋点缺失**。原有课堂看 `anomalies.asrUsageNotTracked` 和 `anomalies.ttsUsageNotTracked`。Realtime 检查评估失败、响应留存与未知卡 ID，保留旧库无法判断的项目。

### 超出本报告范围的观察(供产品决策)

如果发现教学策略类现象(老师没教 X 却在总结里提了 X / 老师该不该用某种话术 / 教学顺序合不合理),**只在这一节列出来,不分析、不出建议**。如果没有,这节可省略。

### 迭代候选(可拆 TODO)

把上面诊断段落里的"迭代方向"汇总成 bullet 列表,每条独立可拆,语气直接(不绕)。

## 写作要求

- **受众是开发者自己**,不要鼓励性语言(没有"小朋友真棒")
- **现象必须引证具体轮次或数据**(轮次号 / 原文 / 数字),不能空喊
- **建议要可落地** — 不能"需要优化 ASR",要写"在 src/lib/voice/asr-proxy.ts 给儿童场景注入课程目标词作 hot_words"这种程度
- **不评判教学**,工程报告只看"是不是按代码写的运行了 / 有没有可观测异常",教学层面的对错放"超出本报告范围"那一节

## 边界情况

- 脚本 exit 1(session 不存在 / DB 不存在):把 stderr 内容贴回对话,不要继续生成报告
- `interactions` 为空:仍出报告。原有课堂标 "零交互,无数据可分析";Realtime 如有 `responses` / `notAttempts`,继续分析这些已留存的回应,只把作答分析标为无已保存作答。
