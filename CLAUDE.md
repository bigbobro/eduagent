# EduAgent 项目规则

> **本文件是项目级 Claude 指南。每次进入项目时自动加载,所有协作行为以此为准。**

## 项目是什么

儿童英语教学 Agent,交付形态是 Mac Electron 桌面 App(开发时用浏览器访问本地 server)。两种课堂模式:

- **原有课堂(按住说话)**:豆包流式 ASR / TTS + OpenAI 兼容 LLM。LLM 在 App 里按设置页的渠道(SiliconFlow / 火山方舟 / DeepSeek / 自定义)取,开发时读 `.env.local` 的 `LLM_*`。
- **Realtime 课堂(自然对话)**:OpenAI `gpt-realtime-2.1`,浏览器经 WebRTC 常开麦,服务端 sideband 执行教学工具。见 architecture.md §16–§18。

- **主入口**:`README.md`(项目介绍 + 怎么跑)
- **当前架构事实文档**:`docs/architecture.md`(living doc,main 上系统的现状)
- **第三方协议参考摘要**:`docs/DOUBAO Protocol/{asr,tts}.md`
- **后续待办**:`docs/TODO.md`
- **性能基线**:`docs/voice-benchmarks.md`

## 文档维护规则(强制)

### 改 bug / 加功能时必同步

涉及以下任一情况,必须**当次 commit 内**同步更新 `docs/architecture.md`:

- 改了模块职责、跨模块的数据流
- 改了协议适配(任何写到 `src/lib/voice/{doubao-codec,asr-proxy,tts-proxy}.ts` 的逻辑)
- 改了 `LessonController` 状态机(新增/移除状态、转移条件)
- 改了关键算法(SpeechExtractor 状态机、PCM 节奏、AudioContext 生命周期)
- 改了性能上的关键决策(prewarm、buffer、timeout 阈值)
- 改了 Realtime 课堂的会话配置、工具、状态同步或通话生命周期(`src/lib/realtime/**`、`src/lib/voice/realtime-classroom.ts`、`src/app/api/realtime/**`)

### 不能只改代码

代码 PR 提交前 self-check:
- [ ] 这次改动是否影响 architecture.md 任何一节?如是 → 同步改
- [ ] 改了协议?同步进 `docs/DOUBAO Protocol/` 的踩坑提示(若是新踩坑)
- [ ] 改了延迟相关?跑测后追加 `docs/voice-benchmarks.md`(若有变化)
- [ ] 完成了 TODO 里的项?把它划掉/标 done
- [ ] 产生了下次还用得上的约定、契约或坑?写进 `docs/specs/` 对应文件(见下方「工程约定」)

### 不能把"以后补文档"当 backlog

文档同步是 commit 的一部分,不是后置 task。"我下次再补"≈ 永远不补。代码 review 看见文档没动,直接拒。

## 工程约定(docs/specs)

- `docs/specs/` 记录本项目的工程约定、接口契约和踩坑结论,入口是 `docs/specs/index.md`。动手前只读和本次改动相关的几篇。
- 任务收尾、commit 前自查:这次有没有产生下次还用得上的约定、契约或坑?有就写进对应 spec(没有合适的就新建,并登记到 index);没有就不写。
- `docs/specs/` 只在本地保存,已加入 `.gitignore`。本仓库是公开仓库,不要提交它,也不要建议提交。`docs/features/`(`to-spec` / `to-tickets` 的产出)同理。
- 分工:`docs/architecture.md` 是系统现状的权威文档;`docs/specs/` 记约定、契约和坑。两边冲突时以代码为准,修正写错的那一份。

## 协议层踩坑前查文档

碰到豆包 ASR/TTS 报错时,**第一动作不是 grep 代码**,是:
1. 看 `docs/DOUBAO Protocol/{asr,tts}.md` 找本项目协议摘要和官方链接
2. 看 user memory 里 `project_doubao_v3_{asr,tts}_protocol.md` 摘的踩坑点
3. 确认不是已知坑后,再动手调试

## 关键约束(继承自 spec)

- **密钥不出服务端。** 任何 `NEXT_PUBLIC_*` 前缀的豆包/LLM 密钥都是 PR review 一票否决。
- **原有课堂 push-to-talk 单一交互。** 不做撤回、不区分长短按,不支持打断(老师说话时空格忽略)。Realtime 课堂是常开麦自然对话,不加按键;外放模式(默认开)下老师说话时不收音、不能插话,关闭后支持插话打断。
- **TTS 长连复用 / ASR 按轮建连。** 详见 architecture.md。
- **VOICE_MOCK=true** 让两种课堂走离线模拟。`POST /api/settings/test` 只有 `scope=realtime` 会直接返回离线结果。`channel`、`voice` 和 `all`（含省略 `scope`）仍可能连接真实服务。独立的服务商探针也可能外连，离线验证时使用本地替身或跳过这些探测。

## 课程内容生成规则

凡是添加、生成、扩展或重生成课程、课程材料、单词卡、句子卡或课程图片,先读 `docs/agent-guidelines/course-authoring.md`,并遵守其中的课程数据、图片生成、批处理和验证规则。

## 凭据(secrets)规则

**任何文档(README、spec、plan、CLAUDE.md、architecture.md、TODO、benchmarks、git commit message、PR description)中,严禁出现真实凭据值。**

包括但不限于:
- `LLM_API_KEY`(各渠道的 key,如 SiliconFlow `sk-...`)、`OPENAI_API_KEY`、`DOUBAO_API_KEY`、`DOUBAO_ACCESS_KEY`、`DOUBAO_APP_ID`;已作废的旧 `MIMO_API_KEY`(`tp-...` 开头)同样不能写
- 数据库连接串里的密码段
- OAuth client secret、JWT signing key

文档里需要演示 env 配置时,**只能用占位**:
```
LLM_API_KEY=<your-llm-api-key>
DOUBAO_ACCESS_KEY=<your-access-key>
```

**触发情况** — 一旦发现 docs / commit / PR 中含有真实凭据(即使 repo 是 private):
1. 立刻在对应控制台 **rotate**(作废 + 重生成)— 这是绝对必须的安全动作,即使后续重写 git history,旧 commit 也可能已被抓取
2. 用 `git filter-repo --replace-text` 重写 git history,把真实值替换成占位
3. force push 覆盖 GitHub
4. 排查别处是否还有泄露(grep `tp-` / 已知 key 前缀 / `*.access_key`)
5. 在 architecture.md / CLAUDE.md 加新防护规则(如本节)

凡是 Claude 在写 docs / spec / plan 时,如需引用 `.env.local` 内容做配置说明,**禁止从用户的 .env.local 复制粘贴真实值**,只能写占位。

## 跑测试

```bash
pnpm test              # vitest 全量单测,改完任一 voice 相关代码必跑
pnpm typecheck         # tsc 跑 tsconfig.json + tsconfig.server.json,与 CI 一致
pnpm run dev           # tsx watch server.ts(自定义 server,支持 WS upgrade)
```

测试不挂才能 commit。改了某个模块一定要看相关的单测是否仍然合理(typecheck 过 ≠ 行为对)。

## 测试自动化原则(强制)

**Claude 是 coding agent,用户的角色是提需求 + 做决策,不是替我跑测试,也不是替我看日志找 bug。**

### A. 自验证职责(基础,每次改代码都要做)

**改完代码,先自己跑通 + 自己加日志,通了才交付用户。**

1. 写新服务 / 加新 endpoint 时,同步加 `console.log` / logger:入口、关键分支、**error path 必加**、出口前。问自己"这服务挂了我能从日志看出哪一步挂吗?"不能就再加。
2. 改完代码先自己 `pnpm run dev`(`run_in_background: true`)+ `curl` / `wscat` / 小 node 脚本 hit endpoint + 看 stdout/stderr。通了才告诉用户"可以测"。
3. 看到 stack trace 自己去 fix,不要扔给用户问"是不是 X 配错了"。
4. 真不能自己验证的场合(浏览器麦克风、主观体感)— 至少把"server 这一侧"自己跑通,只留前端交互给用户。
5. **不能把"用户跑一下看看"当 fallback**。这句话出现之前,先反问"我跑了 X 验证了 Y 吗?"

### B. 集成 / E2E 自动化(系统层,plan 阶段就要列)

写 spec / plan 时,**集成测试方案是独立小节**,不能只列单测就完事:

- **语音/音频**:TTS 生成 fixture audio 喂给 ASR(中英标准句缓存 `tests/fixtures/audio/*.pcm`),不用真人麦克风
- **浏览器交互**:Playwright,模拟键盘 / pointer / WebSocket
- **摄像头/麦克风**:fake media stream(Chrome `--use-fake-device-for-media-stream` flag、`navigator.mediaDevices` mock)
- **第三方 API**:smoke test 用真 endpoint;regression test 录回放(VCR / nock)
- **状态机**:抽纯逻辑单测 + 集成测用 fake transport
- **时序 bug**(像握手延迟丢 PCM):故意 sleep / delay shim 触发,验证 buffer

### 真不能自动化才让用户做(少数情况)

- 主观体验(音色 / 动画顺滑度)
- 无法 mock 的硬件物理(实体麦克风噪声)
- 用户最终验收决策(是否符合产品意图)

**协议错、配置错、状态机错、时序错、并发错 — 都能自动复现 + 自动断言。**

### C. lesson-smoke 强制规则(2026-05-23 起)

**触发条件 = 大改边界**:动以下目录/文件的实质代码,**必须先跑 `pnpm smoke:lesson` 通过再交付**(不是 commit 之前才跑,是改完就跑):

- `src/lib/agent/**`(normalize / memory / session / prompt / orchestrator / speech-extractor)
- `src/lib/voice/**`(lesson-controller / phased-lesson-controller / asr-proxy / tts-proxy / doubao-codec)
- `src/app/api/chat/route.ts`

Realtime 课堂代码(`src/lib/realtime/**`、`src/lib/voice/realtime-classroom.ts`、`src/app/api/realtime/**`)改完必须跑 mock 整课:在隔离的 `VOICE_MOCK=true` server(临时 `DATABASE_PATH`)上执行 `pnpm exec tsx scripts/realtime-browser-smoke.ts --mock --full --base http://localhost:<port>`,通过才交付。`--live` 会花真实 API 费用,只在用户同意时跑。

**例外**(小修不强制,可手动触发):
- UI / 课程数据 / 文档 / dev panel / log 日志改动
- `**/*.test.ts` 测试文件本身
- 这些边界以外的改动

**操作**:
1. 改前确认 dev server 在 :3000 跑(我自己后台起就行,`pnpm dev > /tmp/x.log 2>&1 &`)
2. 改完跑 `pnpm smoke:lesson`,看 stdout 的 pass/fail 行
3. 任一断言 fail 就回去改,不交付。报告写到 `docs/lesson-reports/smoke-<ISO>.md`
4. `smoke:lesson` 先用 Chrome 跑 UI push-to-talk 交互(按钮持按 + Space 持按必须保持 `recording`),再跑 `/api/chat` 文本驱动状态机。文本段还必须检查 teacher speech 与最后的 `show_card` 不冲突,防止"画面切到 bird,老师还让读 dog"。两段任一失败都不能交付。
5. smoke 跑通 ≠ 全部 OK,主观体感仍要真人验,但 server-side 协议层 / 状态机 / token 这些不该让用户跑

**推荐做法（不增加交付门槛）**

- 两个课堂脚本都会创建档案。原有课堂也建议按 [README 离线开发与验证](README.md#离线开发与验证) 使用空闲回环端口、`VOICE_MOCK=true` 和临时 `DATABASE_PATH`。例如服务在 3018 时，用 `SMOKE_BASE=http://localhost:3018 pnpm smoke:lesson`。
- 改动两种课堂共用的逻辑时，建议两种模式都测。必跑范围和例外仍按上面的触发条件判断。
- Realtime 脚本默认打印证据目录，也可用 `--out` 指定目录。建议核对 `results.json` 中的错误、完成状态和麦克风释放情况。

**不能拿 smoke 替换的**:TTS 音感、真实麦克风物理噪声 / ASR 识别质量、UI 动画顺滑、产品验收决策。这些继续走真人测。

### 反例(本项目曾经踩的)

- ❌ "按住空格说一句话,看 console 出几行 [bench]"重复 5 轮找"按下 3 秒才识别" — 应该是 TTS 生成 fixture audio + ASR 测试 1 分钟跑完
- ❌ asr-proxy 改完直接交付,没自己起 server smoke,等用户报"8 秒 timeout"才加诊断 log → 让用户再测贴 log。**正确做法**:改 proxy 当下就加诊断 log,自己起 server + 写小脚本 ws.connect 模拟客户端,看 server stdout 有没有走预期路径
- ❌ 让用户贴"dev server 终端最近 30 行"多轮 — 应该 `run_in_background: true` 起 dev,自己 Read output file
- ✅ 让用户审 actions 跟 TTS 时序"跳得快"主观体感 — 这个真没法自动

## 提交风格

- 单行 subject:`fix(voice): ...` / `feat(...)` / `docs(...)` / `chore(...)`
- body 用 `-` bullet 列实质改动,不是流水账
- HEREDOC 传递 commit message 防 shell 转义问题

## 常见操作速查

- 添加新课程:参考 `src/data/courses/food.ts`;在 `src/data/courses/<id>.ts` 新建 `Course` 对象,append 到 `src/data/courses/index.ts` 的 `allCourses` 数组,并把 id 加进 `course-data.test.ts` 的 catalog 列表。**结构校验是统一的**——`course-data.test.ts` 会对 `allCourses` 跑 `validateCourse()`(`src/data/courses/course-validator.ts`),无需再写课程专属的结构测试。只有当你想钉死某门课的文案(tone / caption / 句子)时,才往 `CONTENT_SPOT_CHECKS` 加一条 spot-check。
- **造课必查同音/易误识词(强制 checklist)**:R2 切卡靠 raw ASR 字面命中目标词,凡是 ASR 大概率听错的目标词不补 `asrAliases` 就会**永远过不去**(踩坑案例:`knight` 被听成 `night`/`夜晚`;`bee` 被听成字母 `B`)。判定不能凭感觉,**用探针实测**:`pnpm tsx scripts/asr-word-scan.ts --only <courseId>`(TTS 标准发音→ASR,直连 Doubao,需 `.env.local` 凭据)。脚本报 MISS 的词,把它实际吐出的文本(英文同音词 / 字母 / 必要时中文)加进该卡 `asrAliases`。注意:① 中文别名要谨慎——加了等于允许孩子说中文也算对,只有"连正确英文发音都被转成中文"才加;② 别名是英文常见短 token(如裸 `b`/`i`)时有轻微误命中风险(仅在该卡当前轮、且需 2 次命中才 clear,风险可控)。探针只覆盖"标准发音被听错"这一类,孩子发音不准仍需真人课验证。把每个 MISS 记进 `src/data/courses/asr-confusables.ts` 并补对应卡 `asrAliases`;`asr-confusables.test.ts` 会用生产 R2 语义断言所有记录的 MISS 都被覆盖(跨全部课程)。
- 切换音色:改 `.env.local` 的 `DOUBAO_TTS_DEFAULT_SPEAKER`,重启 dev
- 临时打点测延迟:在 `LessonController` 等链路里加 `[bench]` 字段打点,验收后必须删(历史 `[bench]` 打点的 commit 已随 history 重写消失,别再去找)
- 排查"按住说话没识别":先看 dev server 终端 `[asr xxxxxxxx]` 行,看 pcmCount / finalSeen
