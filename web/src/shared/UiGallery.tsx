import { GroupPicker, usePopupSession } from "@pa/result-view";
import { LayersIcon, ListFilterIcon } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  ListControlCategory,
  ListToolGroup,
  Popover,
  QueryToolbar,
  QueryToolbarButton,
  Segmented,
} from "#/ui/index";
import { QueryDrawer } from "./QueryDrawer";

const options = [
  "事业部",
  "部门",
  "法人实体",
  "工作地点",
  "雇用类型",
  "年龄段",
  "司龄段",
  "性别",
  "职级",
  "职族",
].map((title) => ({ key: title, title }));
const scopes = [
  { value: "all", label: "全部类型" },
  { value: "mine", label: "我的" },
];

/** Development only. The samples use the same options, selection and production editor. */
export default function UiGallery() {
  const [current, setCurrent] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const popoverSession = usePopupSession(open);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [scope, setScope] = useState("all");
  const label = current.join(" × ") || "整体";
  const picker = (close?: () => void) => (
    <GroupPicker
      options={options}
      current={current}
      commit={(next) => {
        setCurrent(next);
        close?.();
      }}
    />
  );
  return (
    <main className="min-h-0 flex-1 overflow-auto bg-page text-ink">
      <div className="mx-auto flex max-w-4xl flex-col gap-7 p-5 md:p-10">
        <h1 className="text-xl font-medium">组件预览</h1>
        <section className="flex flex-wrap items-center gap-4" aria-label="筛选与排序">
          <Segmented aria-label="范围" options={scopes} value={scope} onValueChange={setScope} />
          {(["quiet", "framed"] as const).map((variant) => (
            <ListToolGroup
              key={variant}
              variant={variant}
              label={variant === "quiet" ? "列表筛选" : "独立筛选"}
            >
              <ListControlCategory
                aria-label="类型"
                icon={<ListFilterIcon />}
                options={scopes}
                value={scope}
                onValueChange={setScope}
              />
            </ListToolGroup>
          ))}
          <Button
            variant="primary"
            onClick={() => {
              setCurrent([]);
              setScope("all");
            }}
          >
            重置
          </Button>
        </section>
        <section className="flex flex-wrap items-center gap-4" aria-label="分组入口">
          <span className="text-caption text-ink-2">分组 · {label}</span>
          <QueryToolbar aria-label="查询工具">
            <Popover
              open={open}
              onOpenChange={setOpen}
              aria-label="选择分组维度"
              trigger={
                <QueryToolbarButton label="选择分组维度" caption="分组" icon={<LayersIcon />} />
              }
            >
              <div key={popoverSession} className="pa-editor-scroll max-h-96 w-56">
                {picker(() => setOpen(false))}
              </div>
            </Popover>
          </QueryToolbar>
          <Button onClick={() => setDialogOpen(true)}>分组弹窗</Button>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="选择分组维度">
            <DialogBody>{picker(() => setDialogOpen(false))}</DialogBody>
          </Dialog>
          <QueryDrawer
            entries={[
              {
                key: "group",
                label: "分组",
                popupLabel: "选择分组维度",
                summary: label,
                icon: <LayersIcon />,
                panel: (close, back) => (
                  <>
                    {back}
                    {picker(close)}
                  </>
                ),
              },
            ]}
          />
        </section>
        <div className="grid gap-6 md:grid-cols-[16rem_minmax(0,390px)]">
          {(["compact", "comfortable"] as const).map((density) => (
            <section key={density}>
              <h2 className="mb-3 text-caption text-ink-2">
                {density === "compact" ? "桌面浮层" : "窄屏抽屉"}
              </h2>
              <div
                data-picker-density={density}
                className="rounded-2xl bg-raised p-3 shadow-popover-glow"
              >
                {picker()}
              </div>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}
