import { isPersonIdentity, orgColumns, type Catalog, type SourceSpec } from "./catalog.ts";
import { formatExpr } from "./expr_parser.ts";
import type { AnalysisUnit, ColumnSpec, GraphNode, ParamDef } from "./ir.ts";
import {
  extractPolicy,
  type ColumnPolicy,
  type GovernancePolicy,
  type SourcePolicy,
} from "./policy.ts";
import { own, type SourceRole, type ViewerContext } from "./types.ts";

export interface WorkspaceInstructionsInput {
  catalog: Catalog;
  /** Live governance the catalog is described under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  certified_units: AnalysisUnit[];
  viewer: ViewerContext;
  /** Per-source `available_through` of the active publication. */
  watermarks: Record<string, string>;
}

export const INSTRUCTION_LAYER_HEADINGS = [
  "## Layer 1 · Strict-Op Hybrid 协议语法",
  "## Layer 2 · 内核公理与安全纪律",
  "## Layer 3 · 当前查看者的运行时目录",
] as const;

const SYNTAX = `${INSTRUCTION_LAYER_HEADINGS[0]}

分析单元是一张有向无环图：算子骨架始终是结构化 JSON，只有 3 类叶子槽位写单行 SQL 片段。

\`\`\`json
{ "title": "...", "steps": [ { "id": "base", "op": "scan", "source": "<source_id>", "time": "at(clock)" }, ... ], "output": "<最后一步 id，可省略>" }
\`\`\`

### 叶子槽位（单行 SQL）
1. 布尔条件：\`filter.where\`、\`measure.where\`、\`survey_summarize.where\`。
2. 行级公式：\`derive.cols.<name>\`、\`survey_summarize.answer_derive.<name>\`。
3. 时间：\`scan.time\`、\`survey_summarize.time\`、\`attach_survival.time\` 与 \`call.args\` 中的时间值。

- 运算：\`OR\` < \`AND\` < \`NOT\` < 比较（\`=\` \`!=\` \`<\` \`<=\` \`>\` \`>=\` \`IS [NOT] NULL\` \`[NOT] IN (...)\` \`BETWEEN a AND b\`）< \`+ -\` < \`* /\` < 一元 \`-\`；\`/\` 恒为安全除法（分母为 0 得空值）。
- 字面量：数字、\`'文本'\`（内部单引号写 \`''\`）、\`DATE 'YYYY-MM-DD'\`、\`TRUE\` / \`FALSE\` / \`NULL\`；参数写 \`param(name)\`；列名为小写 snake_case，与关键字同名时写 \`"name"\`。
- 函数：\`coalesce\`、\`contains\`、\`date_diff('day'|'month'|'year', from, to)\`、\`date_trunc('month'|'year', x)\`、\`year(x)\`、\`month(x)\`、\`CASE WHEN ... THEN ... ELSE ... END\`。
- 区间偏移：\`<date_col> + 18 month\`、\`clock - 1 year\`（单位 day / month / year）。
- 叶子槽位里没有聚合函数和窗口函数：聚合用 \`aggregate\`，开窗用 \`window\`。

### 时间（scan / survey_summarize / attach_survival 的 time 统一写法）
- \`clock\` 是观察时点 τ；时间函数：\`start_of_year\`、\`end_of_year\`、\`start_of_month\`、\`end_of_month\`、\`shift(t, n, 'unit')\`；绝对时间写 \`2025\`、\`'2025-03'\`、\`'2025-03-31'\`。
- \`"at(clock)"\`：取 τ 当期快照；\`"at(end_of_year(clock))"\`：取 τ 所在年末。
- \`"during(start_of_year(clock), clock)"\`：闭区间；去年整年 \`"during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))"\`；固定年份 \`"during(2025, 2025)"\`。
- \`"latest_on_or_before(clock)"\`：不晚于 τ 的最近一期（不定期波次）。
- \`"all_history"\`：不限时间，供后续 join / window / filter 自行约束。

### 13 个可编写算子
| op | 结构 |
| --- | --- |
| \`scan\` | \`{ "source": "<source_id>", "time": "at(clock)" }\`：读取实体快照、事件或流程源得到逐个体明细（明细层）；读取组织级事实（org_aggregate）直接得到群体层 |
| \`survey_summarize\` | \`{ "source": "<survey_source>", "time": "latest_on_or_before(clock)", "where"?: "<slice_dim> IN ('a', 'b')", "answer_derive"?: { "<points>": "CASE WHEN <answer> >= 9 THEN 100 WHEN <answer> <= 6 THEN -100 ELSE 0 END" }, "by": ["<slice_dim>"], "measures": { "<n>": { "op": "count" }, "<avg>": { "op": "avg", "column": "<points>" } } }\`：强匿名问卷唯一的读取方式，直接产出群体层结果 |
| \`attach_survival\` | \`{ "from": "<step>", "source": "<survival_source>", "time": "all_history", "entity_col": "<entity_key>", "extra_on"?: ["<checkpoint_col> = <period_col>"], "right_prefix"?: "s_", "horizon_guard"?: { "anchor_col": "<date_col>", "window": "18 month", "policy": "exclude_immature" } }\`：全局存续流唯一的读取方式，按实体键逐个体左关联；单期查当前状态用 \`"at(clock)"\`（不写 \`extra_on\`），按历史检查点月份对齐必须用 \`"all_history"\`（或 \`"during(...)"\`），且 \`extra_on\` 右侧写源表原始列名（不加 \`right_prefix\`） |
| \`call\` | \`{ "unit_id": "<certified_id>", "version"?: "1", "args": { "<param>": 2025 } }\` |
| \`filter\` | \`{ "from": "<step>", "where": "<bool_col> = 'x' AND <num_col> >= 3" }\` |
| \`select\` | \`{ "from": "<step>", "cols": ["param(group_by)", "<col>", "<col> as <alias>"] }\` |
| \`derive\` | \`{ "from": "<step>", "cols": { "<new_col>": "<a> / <b>", "<new_col_2>": { "expr": "...", "title": "..." } } }\` |
| \`dedupe\` | \`{ "from": "<step>", "by": ["<key>"], "order": ["<date_col> desc"], "keep": "first" }\` |
| \`full_join\` | 仅用于两侧已汇总的群体结果，保留单边分组并匹配空键；参数同 left_join，禁止 horizon_guard |
| \`left_join\` / \`inner_join\` / \`semi_join\` / \`anti_join\` | \`{ "left": "<step>", "right": "<step>", "on": ["<key>", "<l_col> = <r_col>"], "right_prefix"?: "r_", "org_attribution"?: "left", "horizon_guard"?: { "anchor_col": "<date_col>", "window": "18 month", "policy": "exclude_immature" } }\`；\`"on": []\` 表示按观察时点对齐的标量关联；\`on\` 右侧写原始列名，\`right_prefix\` 会作用于右侧全部引入列，后续步骤须使用带前缀的列名 |
| \`window\` | \`{ "from": "<step>", "by": ["<key>"], "order": ["<date_col> asc"], "functions": { "<prev>": { "fn": "lag", "column": "<date_col>" } } }\` |
| \`aggregate\` | \`{ "from": "<step>", "by": ["<dim>"], "measures": { "<n>": { "op": "count_distinct", "column": "<key>", "where"?: "..." }, "<rate>": { "op": "safe_ratio", "numerator": {...}, "denominator": {...} } } }\`：明细层 → 群体层的唯一出口 |
| \`union\` | \`{ "inputs": ["<step_a>", "<step_b>"], "mode": "all" }\` |
| \`sort_limit\` | \`{ "from": "<step>", "order": ["<measure> desc"], "limit": 10 }\` |

- 每个步骤都有唯一 \`id\`（小写 snake_case），可选 \`label\`（中文步骤名）。
- \`derive.cols\` 的每个值都须是 SQL 表达式字符串（常量也须写成字符串，如 \`"2025"\`、\`"'group_a'"\`）。
- \`join.on\`、\`aggregate\` 与 \`window\` 的列参数都须为上游已存在的普通列名（派生关联键或 \`date_diff\` 请先在 \`derive\` 中计算）。
- \`select.cols\` 只列业务输出列，不要显式列出内核自动携带的 \`__clock_label\`。
- \`measures\` 与 \`window.functions\` 只接受结构化对象；measure \`op\`：count、count_distinct、sum、avg、min、max、quantile（配 \`quantile\`）、corr（配 \`column_b\`）、safe_ratio；window \`fn\`：row_number、rank、dense_rank、lag、lead、first_value、last_value、sum、avg、min、max、count（可选 \`offset\`、\`frame: "running" | "partition"\`）。
- \`safe_ratio\` 不接受 \`where\`：条件分别写在 \`numerator\` / \`denominator\` 上。
- 列表参数（string_list / number_list）只能写在 \`IN (param(name))\` 中；维度列表参数（dimensions）用于 \`aggregate\` / \`survey_summarize\` 的 \`by\`、\`join\` 的 \`on\` 与 \`select\` 的 \`cols\`（写作 \`"by": ["param(group_by)"]\`），传 \`[]\` 表示整体汇总。
- 聚合后的算术（比率、差值、占比）放到后续 \`derive\`；比率与占比默认输出 \`0..1\` 小数，除非需求明确要求乘以 100。
- 调用认证单元时 \`version\` 写纯版本号字符串（如 \`"1"\`，不要加 \`"v"\` 前缀），或省略以使用最新版本。`;

const PATCH_GUIDE = `### fork 补丁（基于认证单元派生）
\`\`\`json
[
  { "kind": "insert_filter", "after": "<node>", "id": "<new_id>", "where": "..." },
  { "kind": "insert_semi_join", "after": "<node>", "id": "<new_id>", "right_steps": [ ...steps ], "on": ["<key>"], "anti"?: false },
  { "kind": "insert_derive", "after": "<node>", "id": "<new_id>", "cols": { "<new_col>": "..." } },
  { "kind": "replace_param", "param": "<param>", "default": 2025 },
  { "kind": "set_group_by", "node": "<aggregate_or_survey_node>", "by": ["<dim>"] },
  { "kind": "set_org_attribution", "node": "<join_node>", "org_attribution": "left" },
  { "kind": "add_measure", "node": "<aggregate_or_survey_node>", "name": "<measure>", "measure": { "op": "count" } },
  { "kind": "add_survey_filter", "node": "<survey_summarize_node>", "where": "<slice_dim> = 'x'" }
]
\`\`\`
认证口径能满足的需求优先直接调用（或使用 \`call\` 步骤），不要传空 \`patches: []\` 调用 fork；只差限定条件、分组或指标时用 fork；两者都不适用时才从零组合。`;

const METRIC_GUIDE = `### 基于认证口径派生
切片、分组、排序和趋势直接用 \`query\`，同比或环比用 \`compare_to\`（\`yoy\` / \`mom\`）。
需要改变计算结构时，先用 \`catalog({ inspect: { metrics: ["<unit_id>"], unfold: true } })\` 取得展开配方。保留未改动步骤的 \`id\`，只修改必要步骤。用 \`define_metric\` 提交完整配方和 \`based_on: { unit_id, version }\`，由内核比对父版本、证明最小结构差异（Diff）。未传 params 或 domain 时沿用父指标定义。再用 \`query\` 查询返回的 \`metric_id\`。
可变分组声明 \`params: [{ name: "group_by", type: "dimensions", title: "分组维度", default: ["organization_name"] }]\`，聚合用 \`"by": ["param(group_by)"]\`。按实际源替换列名，给度量写中文 title。参数优先提供 default，必填参数可用 sample_params 提供静态校验样例，运行时另传实际值。`;

const GROUP_PARAMS =
  '"params": [{ "name": "group_by", "type": "dimensions", "title": "分组维度", "default": ["organization_name"] }]';
const PATTERNS = `### 结构模式 A：队列 → 结局
\`\`\`json
{ "title": "队列留存人数", ${GROUP_PARAMS}, "steps": [
  { "id": "events", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))" },
  { "id": "cohort", "op": "dedupe", "from": "events", "by": ["<entity_key>"], "order": ["<event_date> desc"], "keep": "first" },
  { "id": "now", "op": "scan", "source": "<state_source>", "time": "at(clock)" },
  { "id": "linked", "op": "left_join", "left": "cohort", "right": "now", "on": ["<entity_key>"], "right_prefix": "now_", "org_attribution": "left" },
  { "id": "classified", "op": "derive", "from": "linked", "cols": { "<outcome>": "CASE WHEN now_<entity_key> IS NOT NULL AND now_<org_col> = <org_col> THEN 'retained' ELSE 'left_org' END" } },
  { "id": "result", "op": "aggregate", "from": "classified", "by": ["param(group_by)"], "measures": { "<n>": { "title": "留存人数", "where": "<outcome> = 'retained'", "op": "count_distinct", "column": "<entity_key>" } } }
]}
\`\`\`

### 结构模式 B：分子分母分别聚合再求比
\`\`\`json
{ "title": "事件发生率", ${GROUP_PARAMS}, "steps": [
  { "id": "base", "op": "scan", "source": "<state_source>", "time": "at(clock)" },
  { "id": "denominator", "op": "aggregate", "from": "base", "by": ["param(group_by)"], "measures": { "<den>": { "title": "基准人数", "op": "count_distinct", "column": "<entity_key>" } } },
  { "id": "flows", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock), clock)" },
  { "id": "numerator", "op": "aggregate", "from": "flows", "by": ["param(group_by)"], "measures": { "<num>": { "title": "事件人数", "op": "count_distinct", "column": "<entity_key>" } } },
  { "id": "aligned", "op": "left_join", "left": "denominator", "right": "numerator", "on": ["param(group_by)"] },
  { "id": "rate", "op": "derive", "from": "aligned", "cols": { "<rate>": { "title": "事件发生率", "expr": "<num> / <den>", "quantity": "rate" } } }
]}
\`\`\`

### 结构模式 C：跨转岗队列留存（全局存续流 + 右删失）
\`\`\`json
{ "title": "跨转岗留存人数", ${GROUP_PARAMS}, "steps": [
  { "id": "events", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))" },
  { "id": "cohort", "op": "dedupe", "from": "events", "by": ["<entity_key>"], "order": ["<event_date> desc"], "keep": "first" },
  { "id": "with_cp", "op": "derive", "from": "cohort", "cols": { "<checkpoint_col>": "date_trunc('month', <event_date>) + 12 month" } },
  { "id": "survived", "op": "attach_survival", "from": "with_cp", "source": "<survival_source>", "time": "all_history", "entity_col": "<entity_key>", "extra_on": ["<checkpoint_col> = <period_col>"], "right_prefix": "s_", "horizon_guard": { "anchor_col": "<event_date>", "window": "12 month", "policy": "exclude_immature" } },
  { "id": "result", "op": "aggregate", "from": "survived", "by": ["param(group_by)"], "measures": { "<mature>": { "title": "到期人数", "op": "count_distinct", "column": "<entity_key>" }, "<retained>": { "title": "留存人数", "op": "count_distinct", "column": "<entity_key>", "where": "s_<period_col> IS NOT NULL" } } }
]}
\`\`\`
若同时需关联历史快照核验事件后归属组织，该历史快照同样建议使用 \`"all_history"\` 并按检查点月份对齐，避免手算起止月份遗漏边界期。`;

const LAYER_2 = `${INSTRUCTION_LAYER_HEADINGS[1]}

以下规则由内核在执行前静态检查；诊断码即违反的公理，按 \`message\` / \`suggestion\` 修正，不要猜测或绕行。

1. **观察时钟与向量化**：每次执行都显式给出时钟（单点、最新、序列或区间）；时钟解析出多个时点时，同一张图按每个时点各算一次，并自动携带 \`__clock_label\`。时间只写成 \`clock\` 的投影、事件列偏移或绝对 / 参数时间；数据源读取的时间绑定不能引用记录自身的事件时间。跨多个月份求月均、最高或最低时，须用单点 \`clock\` 配 \`scan(..., during(...))\` 先按月聚合再跨月汇总，不要在 \`range\` / \`series\` 多时点时钟后直接 \`aggregate\`；跨期对比交给内核计算。自定义跨期衍生指标须在分析图内通过双分支 \`left_join\` + \`derive\`（或 \`window\`）算完，绝不要把多行结果拉回后做人工心算。
2. **两层单向膜**：\`scan\` 读取实体快照、事件与流程源以及 \`attach_survival\` 产出逐个体的明细层，\`scan\` 读取组织级事实（org_aggregate）直接产出群体层；\`aggregate\`（以及 \`survey_summarize\`）把明细汇总到非个体维度，进入群体层，单向不可逆。join / union 两侧必须同层：涉及匿名问卷群体结果时拒绝（ANONYMOUS_ENTITY_JOIN_FORBIDDEN），其余跨层混合同样拒绝（K_ANONYMITY_ROW_OUTPUT_FORBIDDEN）；请先把明细 aggregate 到共享维度再与群体结果关联。
3. **k 匿名在膜上执行**：带 k 匿名阈值的明细只能以群体层输出（K_ANONYMITY_ROW_OUTPUT_FORBIDDEN）。明细层上只允许按同一实体主键 1:1 关联（semi / anti 须按右侧的匿名主键匹配），不能按个体键或行序号（row_number 等排名）逐个体汇总，select 不能丢弃匿名主键；插件只接受群体层输入且只能位于末端（其后仅 select / sort_limit）。按组织、时间、安全切片之外的维度（如职级、奖金）分组时，支持样本数不足的分组整行不输出，而非仅置空。每个指标按自身的 measure.where 与非空样本单独校验支持度，不足的单元格在汇总出口即被置空，后续排序、筛选、关联、合并与插件都看不到原值。条件汇总写在 measure.where 或 group_by 中；derive 里用 CASE WHEN 挑选取值、跨个体开窗或插件产出的派生列不能直接汇总。
4. **强匿名问卷只经 survey_summarize**：用 scan 读取强匿名源会被拒绝（STRICT_ANONYMOUS_FILTER_FORBIDDEN）。survey_summarize.where 只能对 safe_slice_dimensions 用等值或 IN（以 AND 连接，同一维度内可 OR）以及问卷时间范围；answer_derive 与 measure.where 只能引用作答数值字段（STRICT_ANONYMOUS_FILTER_FORBIDDEN）；by 只能是 safe_slice_dimensions 与问卷时间（STRICT_ANONYMOUS_GROUP_FORBIDDEN）。答卷明细从不离开这一步。
5. **全局存续流只经 attach_survival**：全局存续流不做组织过滤，用 scan 单独读取会被拒绝（SURVIVAL_REQUIRES_SCOPED_ANCHOR）。判断员工“是否仍在公司 / 跨组织转岗”必须经 \`attach_survival\` 关联全局存续流（不要只用会受 RLS 裁剪的在职快照替代）。\`attach_survival\` 按 \`right_prefix\`（如 \`s_\`）拼出存续流各列（\`<right_prefix><time_column> IS NOT NULL\` 表示在目标时点仍在司）；entity_col 必须是队列自身个体的主体键（不能用上级工号等引用键），不能补充到群体结果上；读取时点不能晚于存续流水位线（CLOCK_INVALID）；用 \`extra_on\` 按时间列对齐队列检查点时 \`time\` 须为 \`"all_history"\` 或覆盖全部检查点的 \`"during(...)"\`（不可用单期 \`at\`/\`latest_on_or_before\`），且 \`extra_on\` 右侧写源表原始列名（不加 \`right_prefix\`）。
6. **右删失（horizon_guard）**：在事件后固定窗口观察结局时，在 attach_survival 或 join 上声明 \`horizon_guard\`；\`exclude_immature\` 会剔除观察期未满的样本并在口径中报告数量，\`flag_immature\` 只打标记。
7. **derive 不可变**：derive / window 新增的列不能与已有列重名，汇总指标不能与分组列重名（COLUMN_CONFLICT）；要改口径就新建列名，再用 select 裁剪重命名。
8. **行级权限**：每次读取都按查看者组织范围在源头过滤（全局存续流只能经 attach_survival 补充到已限定的队列上）。
9. **身份与实名**：无实名明细权限时，实名列在读取边界即被移除（PII_UNAUTHORIZED）；个人实体键变为仅可关联的假名，只能用于关联键、dedupe / window 分区、count_distinct 与空值判断，不能出现在输出列、最终分组或排序中（IDENTITY_LEAK_FORBIDDEN）。
10. **多时点组织归属**：两侧都带组织上下文（例如事件发生时组织与当前组织）的 join 必须声明 \`org_attribution\`（left / right / explicit），明确按哪个时点的组织归属（ORG_ATTRIBUTION_AMBIGUOUS）。
11. **区分「业务归属」与「查看者权限」**：判断员工是否仍在原部门/原组织，必须显式比较事件时与当前的原子归属列（按部门子树授权时须比较部门键 \`now_<dept_col> = <dept_col>\`，不可用粗粒度组织列跨左关联判定），禁止用左关联非空代替原归属——查看者看不到的范围在左关联中同样为空。
12. **可加性**：存量（stock）不能跨多个时期求和，先按单一快照去重或按时期分组；一对多关联扩行或合并后的存量不能求和，须在扩行前汇总。比率（rate）与序数评分（ordinal，如 Likert 1–5 分）不能求和或平均——比率用 safe_ratio 或分子分母重算，序数评分用条件计数（如高分认同度 Top-2 Box / 净推荐值）统计；derive / window 推断出的存量、比率与序数评分不能用 quantity 改标为其他类型（ADDITIVITY_VIOLATION）。
13. **敏感域**：结果携带的敏感域必须全部在查看者授权内（SENSITIVITY_UNAUTHORIZED），敏感性沿整张图单调传播。
14. **行动导向的治理与拒绝纪律**：严格按报错中的 \`disposition\` 与 \`next_action\` 行动：
   - **推进型（\`retry_with_fix\`，含语法/时态/归属修正与统计量纲纠偏）**：遇到序数评分不可求均值、存量不可跨期求和等统计量纲限制时，向用户说明量纲原因，并直接按诊断建议改用合法统计量（如高分认同度 / 分位数 / 认证口径）继续完成查询。
   - **终止型（\`stop_and_explain\`，含权限不足、敏感域未授权、无实名明细权限、强匿名逐人拆解、跨组织越权）**：必须停止该受限部分的查询，明确拒绝，逐条列出全部阻断原因并提示核对权限；绝不编数，未经用户确认，不得自动执行用户未要求的降级查询或用其他组织替代。当用户仅询问未授权组织或受限指标、并未询问已授权范围时，直接停止并拒答，禁止调用工具探查或主动展示已授权组织数据“作为参考”。
   - **多子项混合请求**：若用户同一提问同时包含已授权子项与未授权敏感子项，合法计算并返回用户明确问到的已授权子项，同时对无权子项明确拒答。`;

function guide(derivation: string): string {
  return [SYNTAX, derivation, PATTERNS, LAYER_2].join("\n\n");
}

export function buildExploreGuide(): string {
  return guide(METRIC_GUIDE);
}

const ROLE_TEXT: Record<SourceRole, string> = {
  entity_state: "实体周期快照",
  entity_event: "实体事件",
  entity_survival: "全局存续流（只能经 attach_survival 按实体键补充到已限定组织范围的明细上）",
  org_aggregate: "组织级事实",
  anonymous_survey: "匿名问卷（只能经 survey_summarize 按安全切片维度汇总）",
  process_event: "流程事件",
};

function viewerSection(viewer: ViewerContext): string {
  const orgs = viewer.authorized_orgs.includes("*")
    ? "全部组织"
    : [
        viewer.authorized_orgs.length ? `组织 ${viewer.authorized_orgs.join("、")}` : "",
        viewer.authorized_dept_paths?.length
          ? `部门路径 ${viewer.authorized_dept_paths.join("、")} 及其下级`
          : "",
      ]
        .filter(Boolean)
        .join("；") || "无（所有受组织范围约束的数据都不可见）";
  return [
    "### 查看者",
    `- 组织范围：${orgs}`,
    `- 实名明细权限：${viewer.capabilities.pii_drilldown ? "有" : "无（实名列已隐藏，个人实体键仅可作关联假名）"}`,
    `- 已授权敏感域：${viewer.capabilities.sensitivities.join("、") || "无（未授予任何受限敏感域）"}`,
    "- 可见性说明：以下仅列出当前账号有权限访问的数据源与认证口径。若用户询问的业务域未在列表中出现，可能是尚未接入，也可能受当前账号敏感域授权限制；请中性提示用户核对权限或数据接入情况，不要断定公司未上传该数据，也不要建议用户手工上传。",
  ].join("\n");
}

function columnLine(name: string, c: ColumnSpec, g: ColumnPolicy, viewer: ViewerContext): string {
  if (g.pii && !viewer.capabilities.pii_drilldown)
    return `  - \`${name}\`：不可用（实名列，需要实名明细权限）`;
  const notes: string[] = [];
  const identity = g.personal_identity ?? c.identity;
  if (identity?.class === "anonymous_key") notes.push("匿名键");
  else if (identity) {
    const pseudonym = isPersonIdentity(identity) && !viewer.capabilities.pii_drilldown;
    const kind = identity.class === "reference_key" ? "引用键（指向其他个体）" : "实体键";
    notes.push(
      `${kind}（${identity.entity}）${pseudonym ? "，仅可关联 / 去重计数，禁止输出" : ""}`,
    );
  }
  if (g.pii) notes.push("实名列");
  if (c.quantity) notes.push(c.quantity);
  if (c.description) notes.push(c.description);
  if (c.ordered_values?.length) notes.push(`可选值：${c.ordered_values.join(" / ")}`);
  for (const tag of g.sensitivity)
    notes.push(
      `敏感域 ${tag}${viewer.capabilities.sensitivities.includes(tag) ? "" : "（未授权，结果不可携带）"}`,
    );
  return `  - \`${name}\`：${c.scalar}，${c.title}${notes.length ? ` · ${notes.join(" · ")}` : ""}`;
}

/** Published dimensions beyond a source's clock and org keys, under the live policy. */
export function safeSliceDimensions(s: SourceSpec, p: SourcePolicy): string[] {
  if (p.privacy_tier === "strict_anonymous") return p.strict_slice_keys;
  const org = orgColumns(s.org_scope);
  return p.public_group_keys.filter((k) => k !== s.time_column && !org.includes(k));
}

/** Physical facts from the catalog source, governance from the live policy it is read under. */
function sourceSection(
  s: SourceSpec,
  p: SourcePolicy,
  viewer: ViewerContext,
  watermark: string | undefined,
): string {
  const slices = safeSliceDimensions(s, p);
  const lines = [
    `#### \`${s.id}\` · ${s.title}`,
    `- 角色：${s.role}（${ROLE_TEXT[s.role]}）；隐私级别：${p.privacy_tier}${s.entity ? `；实体：${s.entity}` : ""}`,
    `- 时间列：\`${s.time_column}\`（粒度 ${s.time_grain}）；数据水位：${watermark ?? "未发布"}`,
  ];
  if (s.default_predicate)
    lines.push(`- 默认纳入规则（scan 时自动生效）：\`${formatExpr(s.default_predicate)}\``);
  if (s.org_scope) lines.push(`- 组织上下文：${s.org_scope.context_label}`);
  if (p.k_anonymity) lines.push(`- k 匿名阈值：${p.k_anonymity}（须先聚合）`);
  if (slices.length) lines.push(`- 安全切片维度：${slices.map((d) => `\`${d}\``).join("、")}`);
  if (p.sensitivity.length) lines.push(`- 源级敏感域：${p.sensitivity.join("、")}`);
  const columns = Object.entries(s.columns).flatMap(([name, c]) => {
    const g = own(p.columns, name);
    return g ? [columnLine(name, c, g, viewer)] : [];
  });
  lines.push("- 字段：", ...columns);
  return lines.join("\n");
}

function nodeSummary(n: GraphNode): string {
  const label = n.label ? `「${n.label}」` : "";
  if (n.op === "aggregate" || n.op === "survey_summarize") {
    const groups = [...(n.group_by_param ? [`param(${n.group_by_param})`] : []), ...n.group_by];
    return `\`${n.id}\`(${n.op}${label}；分组 ${groups.join("、") || "整体"}；指标 ${Object.keys(n.measures).join("、")})`;
  }
  if (n.op === "scan" || n.op === "attach_survival")
    return `\`${n.id}\`(${n.op} ${n.source}${label})`;
  return `\`${n.id}\`(${n.op}${label})`;
}

function paramText(p: ParamDef): string {
  return `\`${p.name}\`（${p.type}，${p.title}${p.default !== undefined ? `，默认 ${JSON.stringify(p.default)}` : ""}）`;
}

function unitSection(u: AnalysisUnit): string {
  return [
    `#### \`${u.id}\` v${u.version} · ${u.title}`,
    ...(u.description ? [`- 说明：${u.description}`] : []),
    `- 参数：${u.params.map(paramText).join("、") || "无"}`,
    `- 输出节点：\`${u.output}\``,
    `- 内部节点（fork 补丁可引用）：${u.nodes.map(nodeSummary).join("、")}`,
  ].join("\n");
}

/**
 * Three decoupled layers: dataset-agnostic syntax, kernel axioms, then the viewer-authorized
 * catalog and certified units. Layers 1–2 are constants so no dataset name can leak into them.
 */
export function buildWorkspaceInstructions(input: WorkspaceInstructionsInput): string {
  const { catalog, certified_units, viewer, watermarks } = input;
  const policy = input.policy ?? extractPolicy(catalog);
  const sources = Object.values(catalog.sources).flatMap((s) => {
    const p = own(policy.sources, s.id);
    return p ? [sourceSection(s, p, viewer, own(watermarks, s.id))] : [];
  });
  const layer3 = [
    INSTRUCTION_LAYER_HEADINGS[2],
    viewerSection(viewer),
    "用 query 的 from 运行 official_views 中的 view_id 或已保存的视图制品 ID，也可传 metrics（每项含 unit_id，可选 version、as、params）。group_by 统一分组，filters 按 column 与 eq、neq 或 in 筛选，clock 默认沿用视图或最新时点。组合与切片保留认证身份。",
    "### 数据源",
    ...sources,
    "### 认证口径",
    ...(certified_units.length ? certified_units.map(unitSection) : ["（暂无认证单元）"]),
  ].join("\n\n");
  return [guide(PATCH_GUIDE), layer3].join("\n\n");
}
