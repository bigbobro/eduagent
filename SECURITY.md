# Security Policy / 安全策略

## Supported Versions / 支持版本

`main` is the only supported development branch for now. There are no versioned
security maintenance releases yet.

目前仅支持 `main` 开发分支。项目还没有单独的版本化安全维护分支。

## Scope / 范围

EduAgent runs as a Mac desktop app or a local development server. Keep it
on loopback. Profiles separate records on this device and provide no
authentication or access control.

EduAgent 支持 Mac 桌面版和本地浏览器开发。请仅监听回环地址。孩子档案用于区分记录，不提供登录认证或访问控制。

## Secret Handling / 密钥处理

Never commit real provider credentials or local environment files.

不要提交真实 provider 凭据或本地环境文件。

- Keep `.env.local` local only.
- Keep `LLM_API_KEY`, `OPENAI_API_KEY`, `DOUBAO_API_KEY` and legacy Doubao
  credentials server-side. Never expose them through `NEXT_PUBLIC_*`.
- Do not paste secrets into source files, docs, issues, logs, commit messages,
  pull request descriptions, screenshots, or lesson reports.
- If a real key is exposed, rotate it immediately at the provider console before
  continuing any cleanup.

## Server-Side Isolation / 服务端隔离

- The local server proxies push-to-talk ASR, TTS and model requests.
  In Realtime mode the browser exchanges audio directly with OpenAI over
  WebRTC. The server creates the call and handles tools over a sideband connection.
- Desktop settings accept credentials locally and return masked values.
  Keep the settings file, SQLite database including sidecars, logs, smoke
  evidence and diagnostic reports private. Desktop data lives in Electron's
  user data directory. Web development defaults to `db/eduagent.db`.
- Both live modes send lesson content to the configured providers. For offline
  classroom checks, use [mock mode and temporary storage](README.md#离线开发与验证).

## Vulnerability Reporting / 漏洞报告

Please do not file public issues that contain secrets, child data, private
recordings, provider logs, local database content, or exploit details that would
make active abuse easier.

请不要在公开 issue 中粘贴密钥、儿童数据、私人录音、provider 日志、本地数据库内容，
或足以帮助攻击者复现滥用的漏洞细节。

Preferred reporting paths:

1. Use GitHub private vulnerability reporting or a GitHub Security Advisory if
   it is enabled for this repository.
2. If that is not available, contact the maintainer privately at
   `husb.jx@foxmail.com`.

Please include:

- A short description of the issue.
- Affected files or flows.
- Minimal reproduction steps that do not include real secrets or private child
  data.
- Suggested impact and mitigation, if known.

We will review reports as time allows and prioritize issues that can expose
credentials, private local data, or unsafe provider access.

维护者会按时间处理报告，并优先关注可能泄露凭据、私有本地数据或造成 provider
访问风险的问题。
