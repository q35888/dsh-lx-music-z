# dsh-lx-music

DeepSeek Harness 桌面端插件，连接本机运行中的 [LX Music 桌面版](https://github.com/lyswhut/lx-music-desktop)（2.12.7 开放 API），提供：

- **仅播放时显示的上方单行歌词**：挂在 `conversation.input.dock`，与输入框卡片左右齐平；仅播放中显示歌名与当前实时歌词，悬停或聚焦时显示进度与切歌/暂停控制，暂停、停止或断开时零占位。
- **左下角常驻音符入口**：挂在 `conversation.composer.dock` 最左侧，位于统计信息之前。
- **日常听歌浮层**：挂在 `shell.overlay`，支持拖动标题栏、Esc 或点击外部收起，内含：
  - **搜歌**：通过宿主端查询 QQ 音乐公开元数据，支持立即播放与加入待播（通过 `lxmusic://music/searchPlay?data=...` 深链交给本机 LX 执行，不直接改动 LX 私有数据库）。
  - **我的收藏**：以只读方式读取 LX 本地 SQLite 的 `love` 收藏列表。
  - **歌词**：展示完整同步滚动 LRC 歌词，并与 LX 实时歌词行保持一致。

## 前置条件

1. 在 LX Music 桌面版「设置 → 开放 API」中开启本机 HTTP 服务，仅绑定 `127.0.0.1:23330`（不要开启局域网访问）。
2. 克隆本仓库后，在 DeepSeek Harness 桌面端「插件」页添加该本地目录并启用：

```bash
git clone https://github.com/q35888/dsh-lx-music.git
```

> 当前版本的宿主路由（只读收藏数据库路径与 `lxmusic://` 深链调用）针对 macOS 桌面环境实现。

## 开发与验证

```bash
npm run verify
```

`npm run build` 使用 `scripts/build.mjs` 打包 `client.js`；修改客户端代码后，在插件管理页停用再启用 `LX 音乐` 即可重新加载。

架构取舍与边界说明见 `.agents/notes/生效/功能/2026-12-16-LX播放胶囊.md`。
