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
- 令牌按角色命名，不带项目前缀：文字 `primary` / `secondary` / `tertiary` / `inverse` / `disabled` 与 `gray-strong` / `gray-stronger` / `gray-strongest` / `gray-weak` / `gray-weaker`；实色底面 `app-background`、`surface-primary` / `secondary` / `tertiary` / `inverse` / `control` / `elevated`；描边、分隔线、悬停与选中底统一使用半透明层 `trans-2` / `5` / `10` / `15` / `20` / `25`（选中态描边另有 `trans-blue`）；交互与语义色为 `interactive-*`、`highlight*`、`blue-*`、`negative` 与 `negative-weak` / `strong` / `weaker` / `surface`、`positive`、`yellow-*`；浮层底为 `bg-popover` / `bg-modal`。
- 主题偏好写在根元素 `data-theme` 上，未设置时跟随系统；Tailwind 的 `dark:` 变体按同一规则生效，令牌本身用 `light-dark()` 切换。
- 字号为 `text-3xs` 至 `text-4xl`，每档自带行高；字重为 `normal` 420、`book` 450、`medium` 520、`semibold` 580、`bold` 700。阴影使用 `shadow-control`、`shadow-app-section`、`shadow-focus-glow`、`shadow-popover-glow`、`shadow-checkbox`；标题栏高度用 `h-titlebar`，半像素描边用 `border-0.5` 系列。`web/src/lib/cn.ts` 的 tailwind-merge 配置须登记 Tailwind 默认值之外的主题键，否则合并类名时会误删。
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
- **看板版式**：看板在主内容卡内按文档流排版，标题、筛选条与瓦片栅格共用最宽 1100px 的居中列。标题为大号 `medium` 字重，编辑态原位改名。筛选条吸附在滚动区顶部，未吸顶时以列内细线与标题分隔，吸顶后改为通栏底线；时间、粒度、同期比较与组织各为一枚筛选芯片，已生效的条件以值标显示并可单独清除。标题栏承载看板状态（可见性、官方推荐、已归档）与操作；可见性、官方推荐与组织筛选开关在编辑态收进“看板设置”弹出面板。瓦片为 `trans-10` 环线圆角卡片，标题下方以弱化文字注明当前期间及期间部分生效或被忽略的提示；瓦片操作在悬停、键盘聚焦或菜单展开时出现，粗指针设备常显。文本瓦片查看态不加边框，编辑态显示虚线轮廓。编辑态的拖拽手柄在瓦片左外侧、缩放手柄在右下角，均在悬停时出现；拖拽或缩放中的瓦片以 2px `highlight` 环线标示，落点占位为淡蓝色块。
- **治理与授权**：权限决定编辑和管理入口。目录诊断展示聚合计数，定性目录缺口在反馈中查看。能力地图只展示有业务名称且含公开成员的构件。OAuth 同意页从服务端取得已校验的客户端信息后才显示授权操作。

## 5. 共享控件

以下约定由 `web/src/ui/primitives/`、`web/src/ui/kit/` 与 `web/src/ui/shell/` 实现，业务页面不再用 className 覆盖其字号、圆角、内边距与配色。

- **键盘焦点**：按钮、分段项与表头排序等按钮类控件显示 1.5px `interactive-base` 外环（`pa-focus`、`FOCUS_RING`）；输入框、搜索框与选择框在内部控件获得键盘焦点时外框改为 `interactive-base` 描边并加 `shadow-focus-glow`（`pa-focus-within`、`CONTROL_FOCUS`）。
- **按钮**：变体为 `primary`（反色实底）、`secondary`（控件外观：`trans-10` 描边、`surface-control` 底、`shadow-control`，悬停加深描边与底色）、`tertiary`（透明，悬停 `trans-5`）、`tertiary-subtle`（同上但字色 `secondary`）、`primary-destructive`、`secondary-destructive`；尺寸为 `default`、`xs`、`icon`、`icon-sm`、`icon-xs`。文字按钮恒为胶囊形，图标按钮为圆角方形，标题栏图标按钮用 `circular`。禁用的文字与图标按钮去掉底色和阴影，只保留弱化字色。
- **选择框触发器**：`outline` 与 `secondary` 按钮同一外观，`ghost` 透明并在悬停与展开时显示 `trans-5`；尺寸 `sm`、`default`、`field`；右侧上下箭头为 `text-tertiary`，禁用时文字与图标改为 `disabled`。
- **输入框**：透明底、`trans-10` 描边，悬停 `trans-15`；占位文字用 `input-placeholder`；禁用时文字与占位文字为 `disabled`。列表页搜索框窄屏为胶囊形，桌面为圆角 8px。
- **分段控件**（`ToggleGroup`）：轨道默认无底色，`surface` 时使用 `surface-primary`；选中滑块为 `trans-5`，深色主题加 `trans-2` 内描边；未选项 `text-secondary`、悬停 `gray-stronger`，选中项 `text-primary` 且不加粗。`grow` 让各项等分铺满，否则按内容宽度；尺寸 `default`（桌面 32px）与 `small`（28px）。
- **浮层**：下拉、菜单、选择器与弹出面板共用同一表面（`bg-popover`、`backdrop-blur-lg`、`shadow-popover-glow`，桌面圆角 14px）与开合动效。行最小高 32px、圆角 10px，高亮 `trans-5`；分组标签为 `text-tertiary`、桌面 12px；分组之间、分节之间用 0.5px `trans-15` 分隔线；单选列表在选中行尾部显示对勾。宽度档为 `x-small`、`small`、`medium`、`large`、`flexible`。
- **命令面板**：宽 600px，圆角 16px。未输入时只显示提示与 Esc 键帽；输入后显示单一结果列表，每行带类型图标与右侧类型标注，不再按分组列出全部条目。
- **右栏分节**（`InspectorSection`）：各节以 0.5px 底边分隔；标题 13px、`book` 字重，前置 16px `text-tertiary` 图标。传入 `trigger` 时整行标题就是选择器入口，尾部显示加号；受限时改为静态标题并显示原因，不渲染触发按钮；内容区相对标题左缩进 32px；可折叠分节在标题后显示三角标识。详情栏（`face="profile"`）的分节不画分隔线，标题用 `medium` 字重。
- **表格**：表头 `text-tertiary`、常规字重；行线为 `gray-weaker`，行悬停 `trans-2`；行操作菜单（`RowMenu`）仅在行悬停、键盘聚焦或菜单展开时显示，粗指针设备上常显。列表筛选分段（`ListSegment`）选中为 `trans-5` 底。
- **列表页**：报告、看板、数据字典与系统管理各面板共用同一版式：标题与主操作在标题栏，内容区顶部只有一条筛选条（`ListControlBar`，`surface-secondary` 底、0.5px `trans-10` 描边、圆角 12px），左侧依次为分段与分类选择（`ListControlCategory`，透明选择框），右侧为时间范围与搜索；表格在筛选条下方 20px 处开始，不再套外框。字典条目的名称为 14px `medium` 字重，下方附至多两行说明。
- **筛选芯片**（`FilterChip`）：控件外观（`trans-10` 描边、`surface-control` 底、`shadow-control`），桌面高 28px、圆角 7px；前置图标与条件名，已生效时尾部显示 `interactive-strong` 浅底的蓝色值标，可清除时末尾附移除按钮。触发器（`FilterChipTrigger`）作为弹出面板的触发元素使用，键盘聚焦时整枚芯片改为 `interactive-base` 描边。
- **原位编辑**（`EditableText`）：`inline` 变体悬停与聚焦时显示 `trans-10` 描边，用于紧凑标题；`bare` 变体不加描边与内边距，继承所在标题的字号，用于文档式页面标题。
- **复选框、单选与开关**：未选中为 `trans-5` 底加 `trans-10` 描边；选中后复选框与单选改为 `interactive-strong` 实底、`trans-blue` 描边与白色标记；开关选中为 `interactive-base`，白色滑块。三者禁用时降低不透明度。
- **徽标**（`Badge`）：胶囊形描边，默认 `trans-10` 描边配 `text-secondary`，另有 `error`、`success`、`warning` 语义变体。
- **提示**（`Tooltip`）：反色底、圆角 8px、12px `book` 字重，最宽 200px；悬停 500ms 后出现，离开 200ms 后关闭；窄屏不显示，因此提示里不放唯一的操作入口。
- **指标与维度图标**：指标用菱形（`MetricIcon`），维度用层叠（`DimensionIcon`），目录、选择器、配置栏、能力地图与命令面板统一使用这一对；指标域等分组对象改用文件夹图标。
- **应用外框**：外框四周留 6px，主内容卡带 `shadow-app-section` 与 0.5px 描边；左栏分组标题为 13px `book` 字重的 `text-tertiary`，工作区名称为 `medium` 字重；标题栏标题与面包屑为 14px `medium` 字重。
