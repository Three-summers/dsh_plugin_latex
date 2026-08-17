# dsh_plugin_latex — CircuitikZ 电路图渲染插件

把消息中的 CircuitikZ 代码块用本机 LaTeX（xelatex + circuitikz）编译成 SVG 电路图，渲染在回复下方。支持深浅色主题与中文标签。

## 用法

在任意消息（用户或助手）里写围栏代码块：

````markdown
```circuitikz
\draw (0,0) to[V, l=$V_s$, invert] (0,3)
            to[R=$R_1$, i=$i$] (3,3)
            to[C=$C_1$, v^=$v_c$] (3,0) -- (0,0);
```
````

turn 结束后电路图自动出现在消息下方。

- 支持的语言标签：`circuitikz` / `tikz` / `circuit` / 含电路环境的 `latex` / `tex`
- 也支持裸的 `\begin{circuitikz}...\end{circuitikz}` / `\begin{tikzpicture}...\end{tikzpicture}`
- 支持 `[选项]`（如 `[american voltages]`）与围栏前一行作为图注
- 编译错误显示红色错误卡 + LaTeX 日志片段

## 目录结构（永久形态）

| 文件 | 作用 |
|------|------|
| `package.json` | 包声明：`exports["./client"]` 指向 client bundle + `dsh.client` 声明（Web 组合据此发现客户端插件） |
| `host.js` | Host 半部（ESM 模块）：注册 `POST /circuitikz/render` 路由，xelatex 编译 → SVG |
| `client.bundle.js` | Client 半部（`window.__ModuleLoader__.load` 格式）：turnTail 图卡、fence 提取、主题自适应 |
| `dynamic-host.js` / `dynamic-client.js` | 动态插件版（circt-1/pkg-3）的参考备份，临时/无重启场景用 |

## 架构

- **Host**：`webServer.register` 注册 `/circuitikz/render`（POST `{code, theme}` → `{ok, svgBase64, ...}`）；`xelatex` ×2（`-no-shell-escape`、`openin/out_any=p`、命令黑名单）→ `pdftocairo -svg` → base64；内存缓存 + 串行队列 + 20s 超时
- **Client**：`ConversationNodeDefinition` 按 turn 收集代码块（turn 数据 key `circuitikz`，兜底读 `turn-tail`），注册 `conversation.chat.turnTail` 链插槽；`fetch('/circuitikz/render')` 渲染；`theme/change` 事件自适应

## 系统依赖

| 组件 | 用途 | Arch 包名（实测） |
|------|------|------------------------|
| `xelatex` 引擎 | 编译 .tex（支持中文标签） | `texlive-bin` + `texlive-xetex` |
| `circuitikz.sty` | 电路元件宏包 | `texlive-pictures` |
| `tikz.sty` (pgf) | 绘图底层 | `texlive-pictures` |
| `standalone.cls` | 按内容裁边输出 PDF | `texlive-latexextra` |
| `amsmath` / `amssymb` | 标签中的数学公式 | `texlive-latex` |
| `pdftocairo` | PDF → SVG 转换 | `poppler` |
| CJK 字体 | 中文标签（可选但推荐） | `noto-fonts`（Noto Sans CJK SC） |

### 各发行版安装命令

**Arch Linux**（验证过的组合）：
```bash
sudo pacman -S texlive-bin texlive-basic texlive-xetex texlive-latex \
  texlive-latexextra texlive-pictures poppler noto-fonts
```

**Debian / Ubuntu**：
```bash
sudo apt install texlive-xetex texlive-pictures texlive-latex-extra \
  poppler-utils fonts-noto-cjk
```

**Fedora**：
```bash
sudo dnf install texlive-xetex texlive-circuitikz texlive-standalone \
  texlive-amsmath poppler-utils google-noto-sans-cjk-fonts
```

**macOS**（Homebrew）：
```bash
brew install --cask mactex
brew install poppler
```
（用 `brew install texlive` 小体积方案时，另需 `sudo tlmgr install circuitikz standalone`）

**Windows**：⚠️ 目前不支持。插件编译脚本使用 POSIX shell 语义（`mkdir -p`、`rm -f`、`cat > file`），在 DSH 的 PowerShell 执行器下会失败；需改 Host 代码适配后才能运行。

### 一键验证脚本

```bash
for c in xelatex pdftocairo; do command -v $c >/dev/null 2>&1 && echo "OK   $c" || echo "MISS $c"; done
kpsewhich circuitikz.sty standalone.cls amsmath.sty amssymb.sty
fc-list | grep -i "noto sans cjk" | head -1
```

## 安装（永久形态，推荐）

1. **装系统依赖**（见上）并跑验证脚本
2. **链接包到 profile 回退目录**：
   ```bash
   mkdir -p ~/.dsh/profiles/node_modules
   ln -sfn /home/say/code/projects/dsh_plugin_latex ~/.dsh/profiles/node_modules/dsh-plugin-circuitikz
   ```
   （官方文档位置：`$DSH_HOME/profiles/node_modules` 是 out-of-tree 插件的解析锚点；`healProfilesModuleFallback` 只增补不删除，symlink 跨重启安全）
3. **写入 profile 补丁** `~/.dsh/profiles/web/cordis.patch.yml`（顶层 YAML 数组，`insert` 列表）：
   ```yaml
   - insert:
       - id: circuitikz-plugin
         name: dsh-plugin-circuitikz
   ```
   （该文件被 harness **实时监听**：写入后 Host 路由立即热生效；验证：`curl -X POST http://127.0.0.1:3080/circuitikz/render -H 'content-type: application/json' -d '{"code":"\\\\draw (0,0) to[R] (3,0);","theme":"light"}'`）
4. **重启 `dsh web`**：Client bundle 进 Web 组合需要重启（client-modules 对包集合的判定缓存跨重启）
5. 验证：发一条含 ` ```circuitikz ` 代码块的消息，turn 结束后应出现电路图

之后**任何新会话自动生效**，无需再对 Agent 说任何话。

## 安装（动态插件形态，无重启的临时用法）

1. `cordis_define`：kind `new`，idPrefix `circt`；code.host = `dynamic-host.js` 内容、code.client = `dynamic-client.js` 内容
2. `cordis_run`（mode `run`），首次需在 UI 批准
3. 注意：动态插件**不跨进程重启持久化**

## 版本管理

- 修改 `host.js`/`client.bundle.js` 后：Host 半部重启 dsh 生效；Client bundle 内容变化经 `clientModules.rebuilt`（HMR）可热更新，但**包集合变化需重启**
- 停用：删除 `cordis.patch.yml` 中的 insert 行（热生效），或重启后移除 symlink

## 常见问题

| 现象 | 原因/处理 |
|------|-----------|
| 红色错误卡「LaTeX 编译失败」 | 看卡片里的日志片段（`!` / `l.` 行） |
| 「PDF→SVG 转换失败」 | 检查 `pdftocairo`（poppler）是否安装 |
| 图不出现 | 确认代码块语言标签是 `circuitikz`/`tikz`/`circuit`；turn 结束后才渲染；client 部分需重启过 dsh |
| 首次渲染慢 | xelatex 首次建字体缓存，属正常 |
| 深色模式图不清晰 | 主题切换触发重渲（`theme/change` 事件）；无效则刷新页面 |

## 版本记录

- 动态版 pkg-1：初版；`useSession()` 缺 selector → 崩溃
- 动态版 pkg-2：修复 useSession selector；`theme.subscribe` 不存在 → 崩溃
- 动态版 pkg-3：主题订阅改用 `theme/change` 事件 ✅（即 dynamic-host.js / dynamic-client.js）
- 永久版 1.0.0：转为 composition 包形态（host 路由 + client bundle），host 路由已热加载实测通过 ✅

开发验证环境：DSH 0.1.0-rc.6，Arch Linux（WSL2），TeX Live 2026
