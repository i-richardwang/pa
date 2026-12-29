import { orgColumns, type SourceSpec } from "./catalog.ts";
import type { SourcePolicy } from "./policy_validate.ts";
export const INSTRUCTION_LAYER_HEADINGS = [
  "## Layer 1 · Strict-Op Hybrid 协议语法",
  "## Layer 2 · 内核公理与安全纪律",
] as const;

const SYNTAX = `${INSTRUCTION_LAYER_HEADINGS[0]}

分析单元是一张有向无环图：算子骨架始终是结构化 JSON，只有 3 类叶子槽位写单行 SQL 片段。

\`\`\`json
{ "title": "...", "steps": [ { "id": "base", "op": "scan", "source": "<source_id>", "time": "at(clock)" }, ... ], "output": "<最后一步 id，可省略>" }
\`\`\`

### 叶子槽位（单行 SQL）
1. 布尔条件：\`filter.where\`、\`measure.where\`、\`survey_summarize.where\`。
2. 行级公式：\`derive.cols.<name>\`、\`select.cols[].expr\`、\`survey_summarize.answer_derive.<name>\`。
3. 时间：\`scan.time\`、\`survey_summarize.time\`、\`attach_survival.time\` 与 \`call.args\` 中的时间值。

- 运算：\`OR\` < \`AND\` < \`NOT\` < 比较（\`=\` \`!=\` \`<\` \`<=\` \`>\` \`>=\` \`IS [NOT] NULL\` \`[NOT] IN (...)\` \`BETWEEN a AND b\`）< \`+ -\` < \`* /\` < 一元 \`-\`；\`/\` 恒为安全除法（分母为 0 得空值）。
- 字面量：数字、\`'文本'\`（内部单引号写 \`''\`）、\`DATE 'YYYY-MM-DD'\`、\`TRUE\` / \`FALSE\` / \`NULL\`；参数写 \`param(name)\`；列名为小写 snake_case，与关键字同名时写 \`"name"\`。
- 函数：\`coalesce\`、\`contains\`、\`date_diff('day'|'month'|'year', from, to)\`、\`date_trunc('day'|'week'|'month'|'quarter'|'year', x)\`、\`year(x)\`、\`month(x)\`、\`CASE WHEN ... THEN ... ELSE ... END\`。
- 区间偏移：\`<date_col> + 18 month\`、\`clock - 1 year\`（单位 day / month / year）。
- 叶子槽位里没有聚合函数和窗口函数：聚合用 \`aggregate\`，开窗用 \`window\`。

### 时间（scan / survey_summarize / attach_survival 的 time 统一写法）
- \`clock\` 是观察时点 τ；时间函数：\`start_of_<粒度>(t)\`、\`end_of_<粒度>(t)\`（粒度为 week / month / quarter / year，如 \`start_of_quarter(clock)\`）、\`shift(t, n, 'unit')\`；绝对时间写 \`2025\`、\`'2025-03'\`、\`'2025-03-31'\`。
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
| \`call\` | \`{ "unit_id": "<certified_id>", "version"?: "1", "group_by"?: "group_by", "args"?: { "<param>": 2025 } }\` |
| \`filter\` | \`{ "from": "<step>", "where": "<bool_col> = 'x' AND <num_col> >= 3" }\` |
| \`select\` | \`{ "from": "<step>", "cols": ["group_by", "<col>", "<col> as <alias>", { "as": "<new_col>", "expr": "<a> / <b>", "title"?: "...", "quantity"?: "...", "value_unit"?: "percent" }] }\`：含 \`expr\` 的计算输出项会机械展开为 \`derive → select\`（遵循 \`derive\` 不可与上游列重名约束） |
| \`derive\` | \`{ "from": "<step>", "cols": { "<new_col>": "<a> / <b>", "<new_col_2>": { "expr": "...", "title": "..." } } }\` |
| \`dedupe\` | \`{ "from": "<step>", "by": ["<key>"], "order": ["<date_col> desc"], "keep": "first" }\` |
| \`full_join\` | 仅用于两侧已汇总的群体结果，保留单边分组并匹配空键；参数同 left_join，禁止 horizon_guard |
| \`left_join\` / \`inner_join\` / \`semi_join\` / \`anti_join\` | \`{ "left": "<step>", "right": "<step>", "on": ["<key>", "<l_col> = <r_col>"], "right_prefix"?: "r_", "org_attribution"?: "left", "horizon_guard"?: { "anchor_col": "<date_col>", "window": "18 month", "policy": "exclude_immature" } }\`；\`"on": []\` 表示按观察时点对齐的标量关联；\`on\` 右侧写原始列名，\`right_prefix\` 会作用于右侧全部引入列，后续步骤须使用带前缀的列名 |
| \`window\` | \`{ "from": "<step>", "by": ["<key>"], "order": ["<date_col> asc"], "functions": { "<prev>": { "fn": "lag", "column": "<date_col>" } } }\` |
| \`aggregate\` | \`{ "from": "<step>", "by": ["<dim>"], "measures": { "<n>": { "op": "count_distinct", "column": "<key>", "where"?: "..." }, "<rate>": { "op": "safe_ratio", "numerator": {...}, "denominator": {...} } } }\`：明细层 → 群体层的唯一出口 |
| \`union\` | \`{ "inputs": ["<step_a>", "<step_b>"], "mode": "all" }\` |
| \`sort_limit\` | \`{ "from": "<step>", "order": ["<measure> desc"], "limit": 10 }\` |

- 每个步骤都有唯一 \`id\`（小写 snake_case），可选 \`label\`（中文步骤名）。
- \`derive.cols\` 可写 SQL 表达式字符串或含 \`expr\` 的对象，常量也写成表达式字符串（如 \`"2025"\`、\`"'group_a'"\`）。
- 除内建分组轴外，\`join.on\`、\`aggregate\` 与 \`window\` 的列参数都须为上游已存在的普通列名（派生关联键或 \`date_diff\` 请先在 \`derive\` 中计算）。
- \`select.cols\` 只列业务输出列，不要显式列出内核自动携带的 \`__clock_label\`。
- \`measures\` 与 \`window.functions\` 只接受结构化对象；measure \`op\`：count、count_distinct、sum、avg、min、max、quantile（配 \`quantile\`）、corr（配 \`column_b\`）、safe_ratio；window \`fn\`：row_number、rank、dense_rank、lag、lead、first_value、last_value、sum、avg、min、max、count（可选 \`offset\`、\`frame: "running" | "partition"\`），前七个必须写 \`order\`，\`dedupe\` 也是。
- \`safe_ratio\` 不接受 \`where\`：条件分别写在 \`numerator\` / \`denominator\` 上。
- 列表参数（string_list / number_list）只能写在 \`IN (param(name))\` 中。
- group_by 是内建轴，不能用作业务列名。聚合与问卷用 "by": ["group_by"]，关联用 "on": ["group_by"]，投影用 "cols": ["group_by", "<metric>"]。call.group_by 写 "group_by" 转发查询分组，写列名数组指定分组，省略或 [] 只保留固有粒度。固定指标不能转发分组。params 和 call.args 只写业务参数，空时省略。
- 聚合后的算术放到后续 \`derive\`。在数值度量、派生列和窗口函数中用 \`value_unit\` 声明单位，标题省略单位。\`"percent"\` 表示百分比（原值 0.01 显示为 1%），无单位的数值写 \`"number"\`，未声明的比值按原值展示，发布前须明确单位。人均值等其他比值写实际单位（如 \`{"symbol":"件/人"}\`）。\`{"symbol":"件","scale":"万"}\` 以件计算、以万件展示，公式保留原值。数值列加减、比较或合并分支时须有相同的基本单位。带单位的数值参与乘除时，须声明结果单位。
- 调用认证单元时 \`version\` 写纯版本号字符串（如 \`"1"\`，不要加 \`"v"\` 前缀），或省略以使用最新版本。`;

const METRIC_GUIDE = `### 在 query.metrics 中组合、内联与派生
业务参数写在指标引用的 params，分组统一写在查询的 group_by。新查询省略分组时按计算所需的最小粒度返回，通常为整体；续查沿用已有条件。按 controls.dimensions 中的 groupable 选择分组。结果含 degenerate_terms 时说明同值相除或相减的原因，查看各组占比时应选择分组。
切片、分组、排序和趋势直接用 \`query\`，同比或环比用 \`compare_to\`（\`yoy\` / \`mom\`）。
\`query.metrics\` 数组中的每一项都是同等地位的指标引用，可自由混排：
- **具名指标**：\`"<unit_id>"\` 或 \`{ "unit_id": "<unit_id>", "version"?, "local"?, "as"?, "params"? }\`。
- **单源简写（\`aggregate\`）**：\`{ "aggregate": { "title", "source", "time", "where"?, "measures", "based_on"?, "primary_measure"? }, "params"?, "as"? }\`，机械展开为支持动态分组的 \`scan → [filter] → aggregate\`，支持 \`safe_ratio\` 与组织汇总表（\`org_aggregate\`），且必须显式声明 \`time\` 与度量 \`op\`；强匿名问卷须用 \`survey_summarize\`、全局存续流须用 \`attach_survival\`（均使用 \`inline\`）。
- **完整内联（\`inline\`）**：\`{ "inline": { "title", "steps", "output"?, "params"?, "based_on"?, "primary_measure"? }, "params"?, "as"? }\`，用于多源关联、窗口、队列留存、问卷或存续流等完整 DAG。参数定义与调用实参分离：参数定义写在 \`inline.params\`（业务参数可提供 \`default\`），本次查询实参写在同层 \`params\`；\`define_metric\` 中没有 \`default\` 的参数按符号检查，不必提供样例值，运行时再传实际值。

\`call\` 仅用于公式本身依赖另一指标数值的计算；若只是将官方指标与自定义指标并排展示或画组合图，直接并列放入 \`metrics: [...]\` 即可，无需用 \`call\` 包壳。
需要改变认证指标的计算结构时，先用 \`catalog({ inspect: { metrics: ["<unit_id>"] } })\` 取得作者编写的配方，保留 \`call\` 和未改动步骤的 \`id\`，只修改必要步骤。仅当要改某个被调用指标的内部逻辑时，才加 \`unfold: ["<call 步骤 id>"]\`，只展开这一个 \`call\`。若展开会改变转发分组的含义，返回的配方会保留该引用，可单独查阅被引用指标。临时探索直接在 \`query.metrics\` 中传 \`aggregate\` 或 \`inline\`，需要命名并留存时用 \`define_metric\`，均支持附带 \`based_on: { unit_id, version }\`，由内核比对父版本、给出计算结构与配方步骤的差异（Diff）。未传 params 时沿用父指标定义。登记后的指标用 \`query\` 查询返回的 \`metric_id\`。
按实际源替换列名。每个聚合度量（含 safe_ratio 的分子和分母）都写 \`title\` 说明统计的是什么，中英文均可；改了度量条件，就同步更新过时的 \`title\`。`;

const PATTERNS = `### 结构模式 A：队列 → 结局
\`\`\`json
{ "title": "队列留存人数", "steps": [
  { "id": "events", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))" },
  { "id": "cohort", "op": "dedupe", "from": "events", "by": ["<entity_key>"], "order": ["<event_date> desc"], "keep": "first" },
  { "id": "now", "op": "scan", "source": "<state_source>", "time": "at(clock)" },
  { "id": "linked", "op": "left_join", "left": "cohort", "right": "now", "on": ["<entity_key>"], "right_prefix": "now_", "org_attribution": "left" },
  { "id": "classified", "op": "derive", "from": "linked", "cols": { "<outcome>": "CASE WHEN now_<entity_key> IS NOT NULL AND now_<org_col> = <org_col> THEN 'retained' ELSE 'left_org' END" } },
  { "id": "result", "op": "aggregate", "from": "classified", "by": ["group_by"], "measures": { "<n>": { "title": "留存人数", "where": "<outcome> = 'retained'", "op": "count_distinct", "column": "<entity_key>" } } }
]}
\`\`\`

### 结构模式 B：分子分母分别聚合再求比
\`\`\`json
{ "title": "事件发生率", "steps": [
  { "id": "base", "op": "scan", "source": "<state_source>", "time": "at(clock)" },
  { "id": "denominator", "op": "aggregate", "from": "base", "by": ["group_by"], "measures": { "<den>": { "title": "基准人数", "op": "count_distinct", "column": "<entity_key>" } } },
  { "id": "flows", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock), clock)" },
  { "id": "numerator", "op": "aggregate", "from": "flows", "by": ["group_by"], "measures": { "<num>": { "title": "事件人数", "op": "count_distinct", "column": "<entity_key>" } } },
  { "id": "aligned", "op": "left_join", "left": "denominator", "right": "numerator", "on": ["group_by"] },
  { "id": "rate", "op": "derive", "from": "aligned", "cols": { "<rate>": { "title": "事件发生率", "expr": "<num> / <den>", "quantity": "rate", "value_unit": "percent" } } }
]}
\`\`\`

### 结构模式 C：跨转岗队列留存（全局存续流 + 右删失）
\`\`\`json
{ "title": "跨转岗留存人数", "steps": [
  { "id": "events", "op": "scan", "source": "<event_source>", "time": "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))" },
  { "id": "cohort", "op": "dedupe", "from": "events", "by": ["<entity_key>"], "order": ["<event_date> desc"], "keep": "first" },
  { "id": "with_cp", "op": "derive", "from": "cohort", "cols": { "<checkpoint_col>": "date_trunc('month', <event_date>) + 12 month" } },
  { "id": "survived", "op": "attach_survival", "from": "with_cp", "source": "<survival_source>", "time": "all_history", "entity_col": "<entity_key>", "extra_on": ["<checkpoint_col> = <period_col>"], "right_prefix": "s_", "horizon_guard": { "anchor_col": "<event_date>", "window": "12 month", "policy": "exclude_immature" } },
  { "id": "result", "op": "aggregate", "from": "survived", "by": ["group_by"], "measures": { "<mature>": { "title": "到期人数", "op": "count_distinct", "column": "<entity_key>" }, "<retained>": { "title": "留存人数", "op": "count_distinct", "column": "<entity_key>", "where": "s_<period_col> IS NOT NULL" } } }
]}
\`\`\`
若同时需关联历史快照核验事件后归属组织，该历史快照同样建议使用 \`"all_history"\` 并按检查点月份对齐，避免手算起止月份遗漏边界期。`;

const LAYER_2 = `${INSTRUCTION_LAYER_HEADINGS[1]}

以下规则由内核在执行前静态检查；诊断码即违反的公理，按 \`message\` / \`suggestion\` 修正，不要猜测或绕行。

1. **观察时钟与向量化**：每次执行都显式给出时钟（单点、最新、序列或区间）；时钟解析出多个时点时，同一张图按每个时点各算一次，并自动携带 \`__clock_label\`。时间只写成 \`clock\` 的投影、事件列偏移或绝对 / 参数时间；数据源读取的时间绑定不能引用记录自身的事件时间。跨多个月份求月均、最高或最低时，须用单点 \`clock\` 配 \`scan(..., during(...))\` 先按月聚合再跨月汇总，不要在 \`range\` / \`series\` 多时点时钟后直接 \`aggregate\`；跨期对比交给内核计算。自定义跨期衍生指标须在分析图内通过双分支 \`left_join\` + \`derive\`（或 \`window\`）算完，绝不要把多行结果拉回后做人工心算。
2. **两层单向膜**：\`scan\` 读取实体快照、事件与流程源以及 \`attach_survival\` 产出逐个体的明细层，\`scan\` 读取组织级事实（org_aggregate）直接产出群体层；\`aggregate\`（以及 \`survey_summarize\`）把明细汇总到非个体维度，进入群体层，单向不可逆。join / union 两侧必须同层：涉及匿名问卷群体结果时拒绝（ANONYMOUS_ENTITY_JOIN_FORBIDDEN），其余跨层混合同样拒绝（K_ANONYMITY_ROW_OUTPUT_FORBIDDEN）；请先把明细 aggregate 到共享维度再与群体结果关联。
3. **k 匿名在膜上执行**：带 k 匿名阈值的明细只能以群体层输出（K_ANONYMITY_ROW_OUTPUT_FORBIDDEN）。明细层上只允许按同一实体主键 1:1 关联（semi / anti 须按右侧的匿名主键匹配），不能按个体键或行序号（row_number 等排名）逐个体汇总，select 不能丢弃匿名主键。按组织、时间、安全切片之外的维度（如职级、奖金）分组时，支持样本数不足的分组整行不输出，而非仅置空。每个指标按自身的 measure.where 与非空样本单独校验支持度，不足的单元格在汇总出口即被置空，后续排序、筛选、关联、合并都看不到原值，对它们再汇总的合计同样隐藏；群体层 window 读到被隐藏的行时结果同样隐藏（累计与帧聚合按所读的帧，lag / lead 按所读的邻行，排名按整个分区）。条件汇总写在 measure.where 或 group_by 中；derive 里用 CASE WHEN 挑选取值、跨个体开窗产出的派生列不能直接汇总。
4. **强匿名问卷只经 survey_summarize**：用 scan 读取强匿名源会被拒绝（STRICT_ANONYMOUS_FILTER_FORBIDDEN）。survey_summarize.where 只能对 safe_slice_dimensions 用等值或 IN（以 AND 连接，同一维度内可 OR）以及问卷时间范围；answer_derive 与 measure.where 只能引用作答数值字段（STRICT_ANONYMOUS_FILTER_FORBIDDEN）；by 只能是 safe_slice_dimensions 与问卷时间（STRICT_ANONYMOUS_GROUP_FORBIDDEN）。答卷明细从不离开这一步。
5. **全局存续流只经 attach_survival**：全局存续流不做组织过滤，用 scan 单独读取会被拒绝（SURVIVAL_REQUIRES_SCOPED_ANCHOR）。判断员工“是否仍在公司 / 跨组织转岗”必须经 \`attach_survival\` 关联全局存续流（不要只用会受 RLS 裁剪的在职快照替代）。\`attach_survival\` 按 \`right_prefix\`（如 \`s_\`）拼出存续流各列（\`<right_prefix><time_column> IS NOT NULL\` 表示在目标时点仍在司）；entity_col 必须是队列自身个体的主体键（不能用上级工号等引用键），不能补充到群体结果上；读取时点不能晚于存续流水位线（CLOCK_INVALID）；用 \`extra_on\` 按时间列对齐队列检查点时 \`time\` 须为 \`"all_history"\` 或覆盖全部检查点的 \`"during(...)"\`（不可用单期 \`at\`/\`latest_on_or_before\`），且 \`extra_on\` 右侧写源表原始列名（不加 \`right_prefix\`）。
6. **右删失（horizon_guard）**：在事件后固定窗口观察结局时，在 attach_survival 或 join 上声明 \`horizon_guard\`；\`exclude_immature\` 会剔除观察期未满的样本并在口径中报告数量，\`flag_immature\` 只打标记。
7. **derive 不可变**：derive / window 新增的列不能与已有列重名，汇总指标不能与分组列重名（COLUMN_CONFLICT）；要改口径就新建列名，再用 select 裁剪重命名。
8. **行级权限**：每次读取都按查看者组织范围在源头过滤（全局存续流只能经 attach_survival 补充到已限定的队列上）。
9. **身份与实名**：分析查询始终移除实名列（PII_UNAUTHORIZED）。查看名单时保留原人群条件查询人数，传 \`present: {records:true}\`，多指标用 \`present: {records:["headcount"]}\` 指定要展开的指标列。个人实体键变为仅可关联的假名，只能用于关联键、dedupe / window 分区、count_distinct 与空值判断，不能出现在输出列、最终分组或排序中（IDENTITY_LEAK_FORBIDDEN）。
10. **多时点组织归属**：两侧都带组织上下文（例如事件发生时组织与当前组织）的 join 必须声明 \`org_attribution\`（left / right / explicit），明确按哪个时点的组织归属（ORG_ATTRIBUTION_AMBIGUOUS）。
11. **区分「业务归属」与「查看者权限」**：判断员工是否仍在原部门/原组织，必须显式比较事件时与当前的原子归属列（按部门子树授权时须比较部门键 \`now_<dept_col> = <dept_col>\`，不可用粗粒度组织列跨左关联判定），禁止用左关联非空代替原归属——查看者看不到的范围在左关联中同样为空。
12. **可加性**：存量（stock）不能跨多个时期求和，先按单一快照去重或按时期分组；一对多关联扩行或合并后的存量不能求和，须在扩行前汇总。比率（rate）与序数评分（ordinal，如 Likert 1–5 分）不能求和或平均——比率用 safe_ratio 或分子分母重算，序数评分的业务统计方式须由指标定义或用户指定；derive / window 推断出的存量、比率与序数评分不能用 quantity 改标为其他类型（ADDITIVITY_VIOLATION）。
13. **声明顺序**：声明了 ordered_values 的列（如职级段）只有声明顺序：排序、\`<\` / \`<=\` / \`>\` / \`>=\`、min / max 都按它计算，不按文本。比较的另一侧只能是该列的合法取值（域外取值报 DOMAIN_VIOLATION）或声明顺序完全相同的列；full_join 与 union 也不能把声明顺序不同的列、或有序列与普通文本合并成一列（TYPE_MISMATCH）。
14. **数据源与字段授权**：只能读取当前查看者获授权的数据源与字段（ACCESS_UNAUTHORIZED），未获授权的数据源和字段在扫描边界即被阻断且不暴露字段标题或取值域。
15. **行动导向的治理与拒绝纪律**：严格按报错中的 \`disposition\` 与 \`next_action\` 行动：
   - **推进型（\`retry_with_fix\`）**：仅在不改变原问题含义的前提下修正执行方式。
   - **需选择（\`ask_user\`）**：更换统计量、分析范围或业务口径前，说明限制与可选方案，等待用户选择。
   - **终止型（\`stop_and_explain\`，含权限不足、数据源或字段未授权、无实名明细权限、强匿名逐人拆解、跨组织越权）**：必须停止该受限部分的查询，明确拒绝，逐条列出全部阻断原因并提示核对权限；绝不编数，未经用户确认，不得自动执行用户未要求的降级查询或用其他组织替代。当用户仅询问未授权组织或受限指标、并未询问已授权范围时，直接停止并拒答，禁止调用工具探查或主动展示已授权组织数据“作为参考”。
   - **等待型（\`retry_later\`，服务繁忙或查询排队已满）**：与入参无关，不要修改入参，稍后原样重试一次；仍失败则停止并向用户如实说明。
   - **多子项混合请求**：若用户同一提问同时包含已授权子项与未授权子项，合法计算并返回用户明确问到的已授权子项，同时对无权子项明确拒答。`;

export function buildExploreGuide(): string {
  return [SYNTAX, METRIC_GUIDE, PATTERNS, LAYER_2].join("\n\n");
}

/** Published dimensions beyond a source's clock and org keys, under the live policy. */
export function safeSliceDimensions(s: SourceSpec, p: SourcePolicy): string[] {
  if (p.privacy_tier === "strict_anonymous") return p.strict_slice_keys;
  const org = orgColumns(s.org_scope);
  return p.public_group_keys.filter((k) => k !== s.time_column && !org.includes(k));
}
