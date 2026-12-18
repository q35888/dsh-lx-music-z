# LX 音乐 Z（dsh-lx-music-z）

<img src="assets/icon-180.png" alt="LX 音乐 Z" width="76" align="right">

DeepSeek Harness 桌面端本地插件，连接本机运行中的 [LX Music 桌面版](https://github.com/lyswhut/lx-music-desktop)（2.12.7 开放 API），提供：

- **仅播放时显示的上方单行歌词条与实时歌词**：挂在 `conversation.input.dock`，与输入框卡片左右齐平；播放中显示歌名与当前同步歌词，悬停或聚焦时展开切歌与暂停控制，点击可展开实时同步歌词浮层；暂停、停止或断开时返回 `null` 零占位。
- **左下角常驻音符入口**：挂在 `conversation.composer.dock` 最左侧，位于输入框统计信息之前，点击展开或收起日常听歌浮层。
- **可拖动日常听歌浮层**：挂在 `shell.overlay`，支持拖动标题栏、按 `Esc` 或点击外部收起，内含：
  - **搜歌**：通过宿主端查询 QQ 音乐公开元数据，支持立即点播与加入待播（携带 QQ 曲目元数据的立即点播走 `lxmusic://music/play`，避免 `searchPlay` 回落到试听片段；加入待播或非 QQ 曲目走 `lxmusic://music/searchPlay`），不直接写入 LX 私有数据库。
  - **我的收藏**：以只读方式读取 LX 本地 SQLite 中的 `love` 收藏列表。
  - **歌词**：完整同步滚动 LRC 歌词，高亮当前演唱行并自动跟随滚动。

## 界面截图

### 输入框上方单行歌词条

播放中低调显示歌名与当前歌词行，与输入框卡片等宽齐平；暂停或停止时完全隐藏不占空间。

![输入框上方单行歌词条](assets/screenshots/dock-inline.png)

### 输入框上方实时同步歌词

点击歌词条直接展开实时同步歌词浮层，不离开当前对话也能跟唱看词。

![输入框上方实时同步歌词](assets/screenshots/dock-lyrics.png)

### 日常听歌浮层 · 搜歌点播

按歌名、歌手或专辑即时检索，一键播放或加入待播队列。

![日常听歌浮层-搜歌](assets/screenshots/board-search.png)

### 日常听歌浮层 · 我的收藏

只读同步本机 LX Music 收藏列表，支持直接点播或加入待播。

![日常听歌浮层-我的收藏](assets/screenshots/board-favorites.png)

### 日常听歌浮层 · 完整歌词

独立歌词页配合底部播控栏，展示完整同步滚动 LRC 歌词。

![日常听歌浮层-完整歌词](assets/screenshots/board-lyrics.png)

## 前置条件与安装

1. 在 LX Music 桌面版「设置 → 开放 API」中开启本机 HTTP 服务，仅绑定 `127.0.0.1:23330`（不要开启局域网访问）。
2. 安装插件：

```bash
dsh plugin add dsh-lx-music-z
# 或从 GitHub 安装：dsh plugin add github:q35888/dsh-lx-music-z
```

或克隆仓库后在 DeepSeek Harness 桌面端「插件」页添加本地目录并启用：

```bash
git clone https://github.com/q35888/dsh-lx-music-z.git
cd dsh-lx-music-z
npm install
npm run build
```

> 当前版本的宿主路由（只读收藏数据库路径与 `lxmusic://` 深链调用）针对 macOS 桌面环境实现。

## 安全与边界

- 不写入 LX 私有 SQLite 数据库，仅以 `readOnly: true` 查询收藏列表。
- 仅监听本机回环地址，不暴露局域网开放 API，路由受宿主鉴权与回环来源校验保护。
- 点播与待播仅通过白名单校验后的 `lxmusic://` 深链交给本机 LX Music 执行，禁止 shell 拼接。

## 开发与验证

```bash
npm run verify
```

`npm run build` 通过 `scripts/build.mjs` 打包 `client.js`；修改客户端代码后在插件页停用再启用 `LX 音乐 Z` 即可重载。

## License

MIT，详见 [LICENSE](LICENSE)。

---

同系列 Z 插件：[dsh-english-gym-z](https://github.com/q35888/dsh-english-gym-z) · [dsh-zhijing-z](https://github.com/q35888/dsh-zhijing-z) · [novel-reader-z](https://github.com/q35888/novel-reader-z)
