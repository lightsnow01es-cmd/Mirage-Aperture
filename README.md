# Mirage · Aperture 隙光

**v2.0.0**　·　自然科学院 · 深空架构研究所　·　ANS · DSAI

*A Gift to ChatGPT & Codex*

[下载 ZIP · Download](https://github.com/lightsnow01es-cmd/Mirage-Aperture/archive/refs/heads/main.zip)　·　[MIT 代码许可 · Code license](LICENSE)

把 ZIP **完整解压**，再用支持 WebGL2 的浏览器打开 `index.html`，即可离线预览。预览无需登录、Node.js 或调试端口。桌面模式请在 Windows 上安装 Node.js（建议 24 版），先保存工作并自行退出 Codex，再双击 `Start-Codex-Mirage.bat`。启动器依赖兼容的 Windows 商店版 Codex，更新宿主后可能需要适配。

Extract the **entire ZIP** and open `index.html` in a WebGL2 browser. The standalone preview works offline without an account, Node.js or a debugging port. For a compatible Microsoft Store installation of Codex on Windows, install Node.js (24 recommended), save your work, quit Codex and run `Start-Codex-Mirage.bat`. Host updates may affect compatibility.

## 交给 Codex / AI 一键安装 · Install with an assistant

复制下面这段给本机的 Codex。先解压项目，保留目录结构。

> 在当前 Mirage 目录核对 README、Node.js 和本机 Windows 版 Codex。不要关闭、强杀或重启当前宿主，不要改安装文件。若本机 Codex 已在 127.0.0.1:9222 提供调试接口，核实端口属于它后运行 `node inject.js --on` 和 `node inject.js --verify`，确认画布、样式和宿主皮肤均已挂载。若 Codex 尚未启动，使用 `Start-Codex-Mirage.bat` 启动后验证。若正在运行但没有调试端口，请保留当前工作，告诉我怎样在下次冷启动时启用。默认不添加开机自启。

> In this extracted Mirage folder, check Node.js and the Windows Codex desktop app. Leave running sessions and installed files untouched. If Codex owns the local debugging endpoint at 127.0.0.1:9222, run `node inject.js --on` followed by `node inject.js --verify`. Confirm that the canvas, styles and host skin are present. If Codex is closed, use `Start-Codex-Mirage.bat` and verify. If it is running without the endpoint, explain how to enable Mirage at the next cold start. Do not enable automatic startup by default.

## 更新日志 · Changelog

### v2.0.0

- **Luna 月球定型**：默认呈现冷调阴灰白月色与高频岩石肌理、1600+ 多尺度微坑与柔和溅射纹；每次切换约 15% 概率触发 NASA 增强色蓝橙矿物彩蛋（支持 `?mineral=1` 手动预览）。
- **Astra · Cluster 纯白水波星团**：去除糊芯厚雾，改为 18 层黄金角同心驻波星环 + 针尖碎钻星点，叠加双频 3D 水波荡漾与波峰微芒。
- **Terra 地球 & Sol 太阳精修**：柔化 Terra 气旋雨带、收紧陆地点阵黑缝并微提夜灯亮度；Sol 光球升级为炽白金内核与致密对流米粒。
- **隙光转场 v2.0.0（编译行 + 元素分解重排）**：完整版延长至 `3.4 s`（4.2 s 内连切走 `1.35 s` 快速版）；旧星体按水平源码行纹分解，三栏源码墙分栏视差级联显影，目标天体核心物理公式于呼吸留白区点亮后逐字错峰沿二次贝塞尔曲线汇入新天体。
- **流畅度与预热**：启动与打开观测台后空闲分片预热 6 组天体粒子云与源码纹理，彻底消除冷切换 >25 ms 卡顿尖刺；仅在转场期间解锁原生高刷（最高 120 fps），平时保持 60 fps 省电。

### v1.8.29

**界面与可读性**

- **字号与对比度**　统一 10 / 11 / 12 / 13 / 14 / 15px 六级字号体系，提升三级文字与次级说明的对比度，会话阅读带增加暗底，中文字体回退栈更稳定。
- **图标与标签**　放大镜与齿轮改为线性 SVG 图标，快捷键提示统一为 `<kbd>Alt M</kbd>` 样式，列表勾选与徽标对齐修正。
- **减少透明**　新增 `prefers-reduced-transparency: reduce` 适配，在系统要求降低透明效果时自动改用不透明面板。
- **转场界面联动**　切换天体时前三拍界面同步切为黑白极简（CSS 变量切换，不使用祖先滤镜），第四拍随新天体复色平滑插值回目标主题色；转场结束、跳过或中途连切时彻底清理黑白状态。

**有序粒子天体仿真**

- **Sol 太阳**　光球改为有序斐波那契晶格并叠加有机对流米粒与超米粒调制；南北双极黑子群含本影、半影丝与环状排列；日冕改为偶极磁力线 `r = L·cos²λ` 冕盔流线、极区开放流束与 Hα 日珥拱；保留差速自转与临边昏暗。
- **Terra 地球**　内嵌 720×360 真实地理数据（Natural Earth 海岸线与生态地形色带），统一正立球坐标系并加入球体几何深度遮罩，消除上半球黑麻点与大陆穿孔；云层按纬度环流带漂移并含对数螺旋气旋；新增 60 城细微夜景与干线光带、薄壳大气临边增亮。
- **Luna 月球**　两级 3D 域扭曲打碎月海轮廓，高钛海为极深钴靛蓝、低钛海与高地走暖铜赭石；481 个坑（4 命名 + 480 幂律微坑）由坑底压暗、坑壁切向坡度明暗与 3% 同色系细坑沿表达立体浮雕，不再有平涂白圈；四座年轻坑的霜白喷溅改为独立加性粉尘层，角向 fBm 羽状晕取代车轮辐条；保留 120 秒动态月相（减少动态效果时固定 0.72π 盈凸月）、240 秒自转、Lommel–Seeliger 反射与满月防过曝。
- **Astra 旋涡星系**　`astra` 与 `astra-omni` 采用 Lin–Shu 密度波对数螺线旋涡，顶点着色器按轨道相位实时染出蓝/粉密度波与沿臂成团的 H-II 结，核球为丝绒暖金 Sérsic 扁椭球，尘埃为暖深棕软带；场景缓冲升级为 RGBA16F HDR 并配合 Bloom 与 ACES 合成。
- **Astra 球状星团**　`astra-cluster` 采用 Plummer 密度剖面与质量分层，按赫罗图设色（主序暖白、红巨星琥珀橙、水平支蓝白与核心蓝离散星）。
- **Omni 与其余形态**　万象总览保留双焦点（右上 M31 银心 + 左下太阳系）与全息铭文；彩虹星云、星冕与公式投影、黑洞引力透镜逻辑保持。
- **隙光四拍转场**　总时长 2050 ms（Astra 同天体形态切换 1650 ms）：① 极简黑白 ② 源码墙显影（五套物理着色器源码三栏排版）③ 引力水波折射 ④ 八态专属位置与色彩觉醒——Luna 破晓弦弧横扫、Terra 大气临边环抱向心浸润、Sol 日核径向爆发、Astra M31 银心沿双旋臂旋出、Cluster 阶梯闪烁扩散、Rainbow 棱镜扇形扫掠、Crown 天顶双翼天弧流淌、Omni 双焦点网格共振。黑白代码态中途连切自 p = 0.30 重激发；`prefers-reduced-motion`、流速为 0 或影片播放时直接切换。
- **无障碍与可复现**　减少动态效果下粒子动画时间固定为 0、月相固定 0.72π；`?freeze=<秒>` 冻结验收时辅助时钟与 CSS 动画全部停用，同一 URL 两次刷新截图逐像素一致；四档画质粒子总数严格对应 12 / 16 / 19.5 / 30 万，未用槽位 alpha 与尺寸归零；`?transit=<0..1>&from=<body>` 可定格任意一拍。

### v1.8.28

- **独立预览外壳**　补齐命令面板、下拉刷新、套索框选、分栏拖拽把手与宽度徽标的样式；修复页面纵向溢出与底部提示被裁切的问题；侧栏会话列表改为三列网格，标题正确省略、勾选标记归位。
- **命令面板**　支持 ↑↓ / Home / End 选择、Enter 执行、Backspace 返回上一级、Esc 关闭并恢复焦点；新增筛选空状态与「打开 3D 选星台 / 重播初光 / 新建会话」入口；移除搜索按钮的重复事件绑定。
- **分栏与套索**　拖拽宽度精确跟随指针，支持键盘方向键、双击复位并记忆宽度；套索拖拽结束后不再误切会话，普通点击会清除框选。
- **状态同步**　推理按钮文案随当前推理强度更新；复制按钮的计时器不再叠加；消息发送使用安全 DOM 构建。
- **渲染引擎**　启动前在临时 WebGL2 上下文探测着色器编译，失败时回退 2D；移除 WebGL 路径中未使用的 2D 图像缓冲，降低高 DPI 下的内存占用。
- **注入器与启动器**　无参数运行时直接输出用法；校验 `--body` 取值；零依赖 WebSocket 客户端正确回复 ping；错误信息使用实际端口；启动脚本补查 `assets/mirage-first-light.js`。
- **桥接层**　校验 `MIRAGE_BODY`；胶囊内容只在首次挂载时构建；画布 `setPointerCapture` 增加异常保护。

### v1.8.27

- 运行时皮肤、观测台抽屉、3D 星图、星冕、三体徽标、初光与《来时路 · 历史回声》影片。

## 运行与还原 · Run and revert

Windows 桌面接入需要 Node.js 和支持 WebGL2 的图形环境。开发机使用 Node.js 24。天体与控件由本地代码绘制，无需下载外部素材。独立预览可直接打开 [index.html](index.html)，无需调试端口。

The desktop integration uses Windows, Node.js and WebGL2. The development machine runs Node.js 24. Visuals render locally. Open [index.html](index.html) for the offline stage without attaching to a host.

| 入口 / Entry | 用途 / Purpose |
| --- | --- |
| `Start-Codex-Mirage.bat` | 适合在 Codex 完全退出后双击。Start a fresh Codex session with Mirage. |
| `node inject.js --on` | 手动挂载或热更新，成功后解除暂停。Apply, reload or resume. |
| `node inject.js --verify` | 检查真实画布连接、样式、宿主标记和遥测，或报告手动暂停。Check the live mount or report a manual pause. |
| `node inject.js --off` | 卸载并暂停本次应用会话的自动补注。Remove the skin and pause automatic reapplication for this session. |
| `Mirage-AutoWatch.vbs` | 可选的当前用户监听入口。Optional watcher for the current Windows user. |

- 调试端口仅供本机使用，请勿转发或对外开放。卸载皮肤不会关闭已开启的调试端口。要关闭端口，请退出监听，完全退出 Codex 后按原方式启动。
- 启动器和监听器只会对可确认、启动不足 15 秒的单个无端口新会话请求正常关闭。关闭失败或会话已有 15 秒时保留原进程。使用中的窗口应由用户自行保存并退出。
- 如需登录时监听，可将 `Mirage-AutoWatch.vbs` 的快捷方式放入 `shell:startup`。删除快捷方式可取消下次登录启动。手动卸载后，页面刷新仍保持暂停。手动挂载或应用进程冷重启后解除暂停。
- Keep the debugging port local. Removing the skin leaves the port open. To close it, stop the watcher and restart Codex normally. Only a single identified launch under 15 seconds old can receive a normal close request. Neither launcher forces Codex to exit.
- To opt into watching at sign-in, place a shortcut to `Mirage-AutoWatch.vbs` in `shell:startup`. Remove it to disable future starts. A manual pause survives page reloads and ends on manual activation or the next cold launch.

## 观测指南 · Observatory controls

| 操作 / Control | 效果 / Result |
| --- | --- |
| **Mirage** · Alt+M | 打开选星台，调整画质与黑洞参数。Open the 3D selector and tuning controls. |
| 胶囊右半 / Right segment | 转交宿主模型菜单。Open the native model picker. |
| **星图** · Alt+S | 全屏星图，支持拖动、滚轮缩放。Explore the atlas by dragging and zooming. |
| 双击右键 / Double right-click | 召唤或收起漫游黑洞。Esc 退出。Toggle the wandering black hole. Press Esc to dismiss. |
| 双击空白处 / Double-click empty space | Omni 展开推导，GPT-6.3 Astra 召唤星冕或重播星芒。Show Omni derivations or replay the GPT-6.3 Astra flare. |
| Ctrl+K | **仅独立预览页**的命令面板：↑↓ 选择、Enter 执行、Backspace 返回、Esc 关闭。Command menu on the **offline stage only**, with full keyboard navigation. |
| Alt+N | **仅独立预览页**：新建会话并聚焦输入框。New chat on the **offline stage only**. |

Luna（月华）、Terra（星海）、Sol（日冕）、Astra（黑曜）与 Omni（万象）可跟随宿主模型或独立锁定。Mirage 的视觉选择不会替你更换聊天模型。Terra 默认随机显示 1–5 颗卫星，可手动调整到 1–25 颗。Omni 从 525 条跨学科公式与符号中轮换投影。

Astra 有 **M31 旋涡、白色星团、五彩星云、星冕** 四态。支持 GPT-6.3 Astra 联动，星冕可常驻。重复点击 Astra 可循环切换。侧栏徽标保留镂光、慢扫光和指针倾转，Omni 使用研究所所标。

Choose Luna, Terra, Sol, Astra or Omni. Follow the host model or lock the visuals independently. Astra cycles through **M31, White Cluster, Multicolour Nebula and Crown**. GPT-6.3 Astra supports Crown, which stays visible until the appearance changes. Terra supports 1–25 satellites. Omni draws from 525 formulas and symbols.

### 隙光转场 · Orbital Shift

切换天体时先收束为极简黑白与满屏源码墙，经引力水波折射后在新天体专属位置与色彩中复色，全程约 2.05 秒；Astra 四种形态之间约 1.65 秒。黑白代码态中途再切天体时平滑改换目标并从水波拍重新激发；只改推理强度时胶囊提示变化，天空保持原状。减少动态效果、流速为零或播放影片时直接切换。

The sky folds into monochrome code, ripples and then re-ignites in the new body's colours over about 2.05 seconds, or 1.65 seconds between Astra forms. Switching again during the monochrome beat retargets the wave smoothly. Reasoning changes only affect the controls. Reduced motion, zero speed and film playback switch immediately.

### 初光 · First Light

研究所的黑银光圈在冷启动时校准一次，约 3.5 秒。点按、滚动或按键即可略过。Alt+M 打开「深空架构研究所 · 初光」可关闭自动播放，或用「重播初光」观看完整的 6.4 秒动画。遵循系统的减少动态效果偏好。

The institute iris opens once per cold start. Click, scroll or press a key to skip. Open Alt+M to disable autoplay or replay the full 6.4-second sequence. Reduced motion disables autoplay.

### 来时路 · The Way We Came

《历史回声》全片 3 分 06 秒，19 个节点从 Transformer 走到 Codex 应用。山景城与旧金山是机构的地理标记。2022 年段落引用 [OpenAI 发布页](https://openai.com/index/chatgpt/) 首句，附中文翻译。其余对话示例为创作。

在 GPT-6.3 Astra 的「星冕」形态下，按住侧栏水晶徽标 3 秒，或按 Alt+Shift+L。点画面暂停或继续，底部可开声音，Esc 随时返回。影片结束时，蓝白星飞回正在运行的对话。没有可见运行图标时，它回到徽标或窗口中心。双击空白处仍只重播星芒。独立预览页选中星冕即可体验。

With GPT-6.3 Astra in Crown, hold the sidebar emblem for three seconds or press Alt+Shift+L. The film starts muted. Click to pause or resume, enable sound at the bottom, or press Esc to return. Select Crown in the standalone preview to watch offline.

桌面版需要 AutoWatch 和本地 `assets/mirage-way-home-echoes.mp4`。影片按需加载，播放期间暂停天体引擎，退出后释放视频。片中地理数据用于艺术化展示，连线、天体比例和轨道均为视觉演绎。配乐《子午线》为本片程序合成。

The desktop player relies on AutoWatch for on-demand local playback. The 186-second film uses pre-rendered imagery, stylized orbits and illustrative connections. Original synthesized score — *Meridian*.

- 地球夜光与地表 / Earth imagery — NASA Earth Observatory, [Black Marble 2016](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/) and [Blue Marble Next Generation](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography/).
- 云层 / Clouds — [NASA Blue Marble](https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/).
- 月面与海岸线 / Lunar surface and coastlines — [NASA’s Scientific Visualization Studio, Ernie Wright, LRO / LROC](https://svs.gsfc.nasa.gov/4720/) and [Natural Earth 1:50m](https://www.naturalearthdata.com/downloads/50m-physical-vectors/50m-land/).
- 2017–2022 — [Transformer](https://arxiv.org/abs/1706.03762), [GPT](https://openai.com/index/language-unsupervised/), [GPT-2](https://openai.com/index/better-language-models/), [GPT-3](https://arxiv.org/abs/2005.14165), [OpenAI Codex](https://openai.com/index/openai-codex/), [InstructGPT](https://openai.com/index/instruction-following/), [ChatGPT](https://openai.com/index/chatgpt/).
- 2023–2024 — [GPT-4](https://openai.com/index/gpt-4-research/), [Vision & Voice](https://openai.com/index/chatgpt-can-now-see-hear-and-speak/), [GPTs](https://openai.com/index/introducing-gpts/), [Memory](https://openai.com/index/memory-and-new-controls-for-chatgpt/), [GPT-4o](https://openai.com/index/hello-gpt-4o/), [o1](https://openai.com/index/introducing-openai-o1-preview/), [Canvas](https://openai.com/index/introducing-canvas/), [Search](https://openai.com/index/introducing-chatgpt-search/).
- 2025–2026 — [Deep research](https://openai.com/index/introducing-deep-research/), [Codex](https://openai.com/index/introducing-codex/), [GPT-5](https://openai.com/index/introducing-gpt-5/), [Codex app](https://openai.com/index/introducing-the-codex-app/).

### 渲染与休眠 · Rendering and sleep

- WebGL2 粒子渲染、Bloom 辉光与 ACES 风格色调映射。常规质量档位为 12、16、19.5、30 万颗主体粒子，常驻星冕绘制 6.2 万颗。帧率目标为 60 FPS，实际表现取决于设备和窗口负载。
- 可见窗口无任务且无输入 5.5 秒后停止逐帧渲染。输入、重新聚焦或任务开始会唤醒。隐藏窗口暂停。空闲两分钟的黑洞彩蛋保留独立计时。
- **仅 Omni 万象模式**在任务连续运行满 60 秒后点亮右上角的炫彩星云。其余场景减速定格，任务结束后平滑恢复。切出 Omni 即清除彩蛋。四个独立天体保持正常动态，星冕只保留原有的一道蓝白星弧。宿主控件始终可用。
- WebGL2, Bloom and ACES-style tone mapping target 60 FPS. Standard body presets span 120,000–300,000 particles. Crown uses 62,000. Performance varies by device.
- Rendering pauses while hidden or after 5.5 seconds without input or a running task. Input, focus and task activity wake it. The two-minute black hole has its own timer. Only Omni displays the upper-right nebula after 60 seconds of continuous task activity. The rest of the scene settles until the task ends. Leaving Omni clears the effect immediately. Single-body views keep moving, including the original single arc in Crown. Host controls remain usable.

## 署名与致谢 · Credits & acknowledgements

**自然科学院 · 深空架构研究所 (ANS · DSAI)**

**AI 协同创作 / AI tools**　Gemini · Antigravity · ChatGPT / Codex

**参与模型 / Models**　GPT · SCNET · Gemini

### 特别鸣谢 · Special thanks

#### [RMvdesi](https://github.com/RMvdesi/obsidian-prism) · [泷MvI-ng](https://b23.tv/kgLNJwn)

**Obsidian Prism · 黑曜棱镜**　感谢 WebGL2 光学界面、空闲休眠、明暗色板、棘轮滑块和遥测方面的启发。宣传片参考了其离线舞台、光学扫光、拉焦、微距与多窗构图。
The optical UI, idle rendering, palettes, controls and telemetry informed Mirage. The offline stage, light sweeps, rack focus and window arrangements inspired the film.

#### [Levi 卧云 · @Leviwoyun](https://x.com/Leviwoyun)

**《UI 设计 5.0 / 7.0》** — 感谢其公开分享的设计提示词，为 Mirage 的光学视觉与交互设计提供了创作启发。

- 液态玻璃透镜与 RGB 色散、长虹压纹玻璃扫光
- 三次贝塞尔节点光流、153 颗磁力微点向量场、visionOS 三层空间景深
- [gif-factory](https://woyun.me) 对 AI 创作工作流和开源作品展示的启发

Thank you for sharing the design prompts behind *UI Design 5.0 / 7.0*. They inspired the glass refraction, fluted highlights, Bézier light paths, 153-point field and three depth planes. *gif-factory* informed the creative workflow and presentation.

#### 时代丶先驱者 · Bilibili

**《星雾重构实机演示》**　感谢微倾 3D 窗口、负空间排版、章节胶囊、细线指示框、时间轴和立体徽标带来的视觉启发。
The tilted desktop, negative space, chapter markers, callouts, timeline and dimensional emblem informed the film’s visual language.

### 视觉与交互灵感 · Visual and interaction references

| 作者或项目 / Creator or project | 作品与启发 / Work and inspiration |
| --- | --- |
| **[Yasir · @yasirahmadnoori](https://x.com/yasirahmadnoori)** | 宇宙尺度色卡的空间纵深与星云色彩 / Low Orbit, Pleiades, Orion Nebula and Andromeda |
| **[Ercan · @ercankeskinx](https://x.com/ercankeskinx)** | Sky Gradient Palettes 的竖向渐变、百分比刻度、HEX 色标与色块胶囊 / Gradients, scales, hex stops and swatches |
| **[百草净华NXD](https://www.bilibili.com/video/BV1ozYX6wE64/)** | 《黑洞v3版》中的引力透镜与吸积盘 / Lensing and accretion disk lighting |
| **[XboxNahida](https://github.com/XboxNahida/ghostty-blackhole-main)** | Ghostty Blackhole 的空闲触发与手动召唤 / Idle and manual triggers for a wandering black hole |
| **[Gravity Journey](https://gravity-journey-d8frjj7e4075568c-1486766805.tcloudbaseapp.com/)** | 光圈揭幕、天体轨迹、仪表标记与 WebGL 降级 / Aperture reveal, orbital curves, instrument markers and fallback design |

### 科学、技术与交互参考 · Science, technology and interaction

- **宿主与协议 / Host and protocol**　OpenAI ChatGPT / Codex Desktop。Mirage 通过本机 Chrome DevTools Protocol（`127.0.0.1:9222`）挂载界面，不改动安装文件。 / Mirage attaches at runtime over local CDP and leaves the installed app untouched.
- **天体与轨道 / Celestial references**　JWST 深空影像中的电离星云色彩、M31 仙女座星系的旋涡结构，以及 Moore 与 Chenciner–Montgomery 研究的三体「8 字形」周期轨道。 / JWST nebula palettes, the spiral structure of M31 and the figure-eight three-body choreography studied by Moore and Chenciner–Montgomery.
- **桌面交互 / Desktop interaction**　Raycast 的分层命令面板启发了独立预览页的二级菜单。visionOS 的空间层次启发了三层景深。 / Raycast inspired the preview’s nested commands, and visionOS inspired the three depth planes.

### 图形来源 · Graphic source

[Simple Icons 13.21.0](https://github.com/simple-icons/simple-icons/tree/13.21.0) · OpenAI 六瓣结的矢量路径，详见源码中的标注。 / Vector path for the OpenAI mark, also credited in the source.

本仓库仅含内置影片《来时路 · 历史回声》，不含宣传片。The only video bundled here is The Way We Came · Echoes.

## 使用许可 · License

本项目的原创代码按 [MIT 许可证](LICENSE) 发布。你可以免费下载、使用、修改、再发布及商用，分发副本或实质性部分时须保留版权及许可声明。

- **影片和音乐**　内置《来时路 · 历史回声》及其配乐可随本项目下载并在本地播放，不在代码的 MIT 授权范围内。其他用途请另行取得相应许可。
- **第三方素材和品牌**　上文列出的影像、数据、图标、商标及引文归各自权利人，适用各自的使用条件。鸣谢不代表原作者或机构参与或背书。

Original Mirage code is available under the [MIT License](LICENSE). You may use, modify, redistribute and sell that code while retaining the copyright and permission notices. The bundled film *The Way We Came · Echoes* and its score may be downloaded with the project for local playback. They are excluded from the code license. Other uses require separate permission. Third-party images, data, icons, marks and quotations remain subject to their respective terms. Credits do not imply endorsement.

## 演示与独立声明 · Demo and independent project notice

独立舞台的会话为虚构示例，可离线逐帧渲染。正式视频工程与输出单独管理。发布源码时请排除 `work/`、本机日志、截图与临时文件。

Mirage 是独立社区项目，与 OpenAI 无隶属、合作或官方背书关系。运行时皮肤不修改官方安装文件，可卸载。

The offline stage uses fictional conversations. Production footage and personal captures stay outside the release. Mirage is an independent community project, unaffiliated with and not endorsed by OpenAI. The skin is reversible and leaves installed application files unchanged.
