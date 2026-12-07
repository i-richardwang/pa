# PA 控制台 UI 规格

本文记录跨页视觉、布局与交互原则。具体取值与可执行约束以真源为准：

| 内容 | 真源 |
| --- | --- |
| 令牌、主题与图表配置 | [`packages/result-view/src/tokens.css`](../packages/result-view/src/tokens.css)、[`design_tokens.ts`](../packages/result-view/src/design_tokens.ts)、[`chart_config.ts`](../packages/result-view/src/chart_config.ts)、[`web/src/styles/app.css`](../web/src/styles/app.css) |
| 宿主场景与看板尺寸 | [`packages/result-view/src/scene.ts`](../packages/result-view/src/scene.ts)、[`web/src/features/boards/tile_sizing.ts`](../web/src/features/boards/tile_sizing.ts) |
| 分层与界面边界守卫 | [`scripts/check_frontend_architecture.ts`](../scripts/check_frontend_architecture.ts)、[`web/src/ui`](../web/src/ui/index.ts) |
| 呈现与时间合同 | [`presentation_contract.md`](./presentation_contract.md)、[`time_contract.md`](./time_contract.md) |

## 1. 视觉与反馈原则

- 共享色值与字体来自 `packages/result-view/src/tokens.css` 与 `design_tokens.ts`，业务页面、路由与组合组件禁止书写裸十六进制色值。
- 令牌按角色命名，不带项目前缀：文字 `primary` / `secondary` / `tertiary` / `inverse` 与 `gray-strong` / `gray-stronger` / `gray-strongest`；实色底面 `app-background`、`surface-primary` / `secondary` / `tertiary` / `inverse` / `control` / `elevated`；描边、分隔线、悬停与选中底统一使用半透明层 `trans-2` / `5` / `10` / `15` / `20` / `25`；交互与语义色为 `interactive-*`、`highlight*`、`negative`、`positive`、`yellow-*`；浮层底为 `bg-popover` / `bg-modal`。
- 字号为 `text-3xs` 至 `text-4xl`，每档自带行高；字重为 `normal` 420、`book` 450、`medium` 520、`semibold` 580、`bold` 700。阴影使用 `shadow-control`、`shadow-app-section`、`shadow-focus-glow`、`shadow-popover-glow`；标题栏高度用 `h-titlebar`，半像素描边用 `border-0.5` 系列。`web/src/lib/cn.ts` 的 tailwind-merge 配置须登记 Tailwind 默认值之外的主题键，否则合并类名时会误删。
- 图表默认色板共 12 色，浅色与深色主题取同一组色值；`tokens.css` 与 `design_tokens.ts` 的取值由 `design_tokens.test.ts` 校验一致。
- 工作区以中性底色、细描边与留白区分层级，主内容卡内不套卡；彩色用于数据系列、焦点和语义反馈，危险色仅用于破坏性操作。
- 悬停只标示指针位置，不引入新色义；禁用态不加可用态没有的边框或底色；聚焦与悬停不叠加出第三种样式；页面选中区与浮层菜单选中行样式不混用。
- 破坏性操作要么支持撤销（归档即软删除写库，恢复操作执行反向变更），要么事先确认。
- 动效不改变元素位置与尺寸，开启“减少动态效果”时关闭非必要动效；等待态不显示倒计时、轮换文案或假进度条。

## 2. 信息密度、路由与容器约定

- 结果渲染器按 `ViewScene`（`card` / `tile` / `page`）选择布局，结果、加载中、空结果和错误共用容器。MCP 结果卡保留一个全屏入口，进入后展示全部结果行。查看者无图型切换开关。
- 单元格默认一条信息，仅允许两类例外：对象名称下方附识别码、字典条目下方附一句口径说明。界面一律使用业务标题，不暴露语义 ID、物理字段名或英文 slug。
- 应用基于 TanStack Start 与浏览器 History API 路由，分类切换和定位参数写入 URL 查询参数（如 `?tab=`、`?item=`、`?from_run=`），页内即时筛选存页面状态。
- 交互原语统一经 `web/src/ui/primitives/` 封装 Base UI；业务页面、路由与复合组件禁止直接引入 `@base-ui/react`，也禁止使用原生 `<select>`、`<details>` 与 `<input type="month">`（日期与月份统一使用 `MonthPicker`）。人员头像圆形，其他对象方形。
- 右侧栏由应用外框 `AppShell` 统一提供（配置栏紧凑且不响应 Esc；详情栏宽松，无浮层时 Esc 收起）；模态抽屉 `Sheet` 用于打断流程查看构成记录或版本历史；`Dialog` 仅用于提交或确认表单，多层弹层保留下层上下文并将键盘焦点限制在顶层，关闭后返回触发位置。

## 3. 图表、表格与构成记录

- **图表**使用 ECharts SVG 和 HTML 图例。系列默认按色板或作者指定颜色绘制。长坐标图图例按原序折叠，可展开滚动查看；饼图保留全部扇区图例。悬停或键盘聚焦图例、指向已钉住的读数卡条目时，仅聚焦系列保留原色和数值标签。失焦后恢复原样。
- **柱图方向**在样式面板的「显示」区选择。方向控件说明图型或分类数造成的限制。横向单系列非堆叠图逐行显示排行数值，多系列或堆叠图在滚动区外保留图例。卡片的横向绘图区与排行列表共享可见行数上限。
- **回退说明**由共享视图在工作台、看板瓦片和结果卡片各显示一条，优先呈现当前编译原因，其次采用服务端原因。
- **读数卡与指标卡**：悬停跟读不捕获指针，点击后钉住以聚焦或下钻；饼图无类目轴与指示线，一次列出全部扇区。卡片和表格的差值使用中性色与正负号，百分比之差以百分点显示。
- **表格**：区分真实零值、空值（破折号 `—`）与受保护单元格；行标识首列固定，宽表横向滚动并在右缘渐隐提示；热力色块（`ShadeChip`）留内边距不遮行分隔线，按底色明暗切换 `primary` / `inverse` 字色。
- **构成记录下钻**：仅当当前宿主提供下钻且查看者获准查看该指标单元格时，单元格在悬停/聚焦时显露可点击态。表格总计行、计算列、占比列、空值与受保护单元格不提供明细；整段指标卡获准时按汇总坐标请求构成记录。明细抽屉支持搜索、排序、分页，单行详情采用属性列表表格而非结果网格。
- **导出**：导出入口绑定已运行结果。MCP 卡片优先使用宿主原生下载，桥接失败且宿主支持打开链接时使用同一票据的浏览器下载入口。文件格式与大小限制见 [CSV 交付](./storage_model.md#csv-交付)。

## 4. 工作台、看板与导航安全

- **工作台**：外框为背景画布、声明式分组左侧栏与唯一滚动主区，窄屏下配置栏改浮层。新探索、已保存报告与历史运行共用同一工作台编辑器，标题原位编辑；数据配置栏按“筛选 → 指标 → 分组”顺序排列，辅以可折叠的“排序与汇总”（总计、排序、Top-N 与结果条件），共享期间在底栏，列级独立期间覆盖与局部筛选独立保留。主体标记草稿与已运行条件的差异，导出与构成记录始终关联已运行结果；指标、维度与时间双向禁用不可选项并展示同一原因，历史冲突在运行时报错而不静默改写。样式面板按当前结果禁用无法绘制的图型，单指标通道使用单选控件，唯一不可改通道展示为只读项，总计开关仅在表格样式中显示。
- **看板**：卡片引用报告。看板期间只作用于继承共享期间的列，界面提示期间部分生效或被忽略。启用组织筛选后在查看者授权范围内重算。共享看板涉及私有报告时，向所有者展示待发布列表并取得确认。报告与看板修订冲突时保留草稿并提示重新载入，离开未保存工作区前提示确认。
- **治理与授权**：权限决定编辑和管理入口。目录诊断展示聚合计数，定性目录缺口在反馈中查看。能力地图只展示有业务名称且含公开成员的构件。OAuth 同意页从服务端取得已校验的客户端信息后才显示授权操作。
