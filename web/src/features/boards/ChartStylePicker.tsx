import {
  type ChartStyle,
  ChartStyleSample,
  CHART_PALETTES,
  resolveChartStyle,
  similarSwatch,
  STANDARD_STYLE,
  useDarkTheme,
} from "@pa/result-view";
import { PipetteIcon, PaletteIcon } from "lucide-react";
import { CustomPaletteSchema } from "@pa/server/console-protocol";
import { useId, useState, useMemo } from "react";
import { cn } from "#/lib/cn";
import {
  Button,
  HeaderTextAction,
  Input,
  PopoverRoot,
  PopoverPopup,
  PopoverTrigger,
  Segmented,
} from "#/ui/index";
import { sameStyle } from "./chart_style";

type Choice = keyof typeof CHART_PALETTES | "custom";
const slots = CHART_PALETTES.classic.map((_, index) => index);
type Props = {
  saved?: ChartStyle;
  preview: ChartStyle | null;
  disabled: boolean;
  conflict: boolean;
  onPreview: (style: ChartStyle | null) => void;
  onApply: (style: ChartStyle) => void;
};

export function ChartStylePicker({
  saved = STANDARD_STYLE,
  preview,
  onPreview,
  onApply,
  disabled,
  conflict,
}: Props) {
  return (
    <PopoverRoot open={preview !== null} onOpenChange={(open) => onPreview(open ? saved : null)}>
      <PopoverTrigger
        render={
          <HeaderTextAction
            compact
            icon={<PaletteIcon />}
            aria-label="图表风格"
            title="图表风格"
            disabled={disabled || conflict}
          >
            图表风格
          </HeaderTextAction>
        }
      />
      <PopoverPopup
        align="end"
        aria-label="图表风格"
        className="w-88 max-w-[calc(100vw-24px)] overscroll-contain"
      >
        {preview && (
          <StylePanel
            style={preview}
            saved={saved}
            disabled={disabled}
            conflict={conflict}
            onPreview={onPreview}
            onApply={onApply}
          />
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}

function StylePanel({
  style,
  saved,
  disabled,
  conflict,
  onPreview,
  onApply,
}: Omit<Props, "preview"> & { style: ChartStyle }) {
  const dark = useDarkTheme();
  const [custom, setCustom] = useState<string[] | null>(null);
  const [slot, setSlot] = useState<number | null>(() => (Array.isArray(style.palette) ? 0 : null));
  const [entry, setEntry] = useState<{ text: string; error?: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const hintId = useId();
  const ink = useMemo(() => resolveChartStyle(style, dark), [style, dark]);
  const sample = useMemo(() => ink.sample(slot ?? 0), [ink, slot]);
  const choice = typeof style.palette === "string" ? style.palette : "custom";
  const selected = ink.palette[slot ?? 0]!.light;
  const similar =
    slot !== null && Array.isArray(style.palette) ? similarSwatch(style.palette, slot) : -1;

  function choose(next: Choice) {
    setEntry(null);
    if (Array.isArray(style.palette)) setCustom(style.palette);
    setSlot(next === "custom" ? 0 : null);
    const palette = next === "custom" ? (custom ?? ink.palette.map((p) => p.light)) : next;
    onPreview({ ...style, palette });
  }
  const invalid = entry?.error;
  const error = editing && entry && /^#?[0-9a-f]{0,5}$/i.test(entry.text) ? undefined : invalid;
  function changeColor(value: string) {
    if (slot === null) return;
    const text = value.trim();
    const hex = text.startsWith("#") ? text : `#${text}`;
    const result = CustomPaletteSchema.safeParse(
      ink.palette.map(({ light }, i) => (i === slot ? hex : light)),
    );
    setEntry({ text, error: result.error?.issues[0]?.message });
    if (result.success && result.data[slot] !== selected)
      onPreview({ ...style, palette: result.data });
  }
  return (
    <div className="flex flex-col gap-3 p-2.5">
      <div className="flex items-center justify-between">
        <span className="font-medium text-body">{slot ? `系列 ${slot + 1} 示例` : "趋势示例"}</span>
        <span className="text-secondary">{sameStyle(saved, style) ? "当前报告" : "预览中"}</span>
      </div>
      <ChartStyleSample ink={sample} />
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5 border-t border-line pt-3">
        <span>样式</span>
        <Segmented
          block
          aria-label="图表样式"
          value={style.design}
          options={[
            { value: "standard", label: "标准" },
            { value: "briefing", label: "简报" },
            { value: "editorial", label: "刊物" },
          ]}
          onValueChange={(design) => onPreview({ ...style, design })}
        />
        <span>配色</span>
        <Segmented
          block
          aria-label="配色"
          value={choice}
          options={[
            { value: "classic", label: "经典" },
            { value: "mineral", label: "墨蓝" },
            { value: "custom", label: "自定义" },
          ]}
          onValueChange={choose}
        />
      </div>
      <div className="grid grid-cols-8 justify-items-center">
        {slots.map((i) => (
          <Button
            key={i}
            variant="tertiary"
            size="icon-sm"
            aria-label={`系列 ${i + 1} 配色`}
            aria-pressed={slot === i}
            onClick={() => {
              setSlot(i);
              setEntry(null);
            }}
          >
            <span
              className={cn(
                "block size-5 shrink-0 rounded-full",
                slot === i && "outline outline-ink outline-offset-2",
              )}
              style={{ backgroundColor: ink.series(i) }}
            />
          </Button>
        ))}
      </div>
      {slot !== null && (
        <div>
          <div className="flex items-center gap-2">
            <span className="mr-auto text-ink-soft">
              {slot === 0 ? "主色" : `系列 ${slot + 1}`}
            </span>
            {error && (
              <Button size="xs" variant="tertiary" onClick={() => setEntry(null)}>
                还原
              </Button>
            )}
            <span
              className="relative grid size-7 place-items-center rounded-full outline-offset-2 has-[:focus-visible]:outline pointer-coarse:size-10"
              style={{ backgroundColor: ink.series(slot) }}
            >
              <PipetteIcon aria-hidden className="size-3.5 text-brand-ink" />
              <Input
                type="color"
                aria-label="选择颜色"
                value={selected}
                onChange={(e) => changeColor(e.target.value)}
                className="absolute inset-0 size-full! p-0! opacity-0 [&_input]:size-full [&_input]:cursor-pointer"
              />
            </span>
            <Input
              aria-label="浅色色值"
              aria-invalid={Boolean(error)}
              aria-describedby={hintId}
              value={entry?.text ?? selected.toUpperCase()}
              onKeyDown={(e) => {
                if (e.key === "Escape" && invalid) {
                  e.preventDefault();
                  setEntry(null);
                }
              }}
              spellCheck={false}
              autoComplete="off"
              size="sm"
              className="w-25! font-mono"
              onChange={(e) => changeColor(e.target.value)}
              onBlur={() => setEditing(false)}
              onFocus={(e) => {
                setEditing(true);
                e.target.select();
              }}
            />
          </div>
          <div
            className={cn("mt-1 text-2xs", error ? "text-ink-danger" : "text-secondary")}
            id={hintId}
            aria-live="polite"
          >
            {error ||
              (similar >= 0
                ? `浅色下与系列 ${similar + 1} 颜色接近，建议拉开差异`
                : "按浅色外观选色，深色模式自动适配")}
          </div>
        </div>
      )}
      {conflict && (
        <span role="alert" className="text-ink-danger">
          报告已在其他位置更新，请关闭预览后核对。
        </span>
      )}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button variant="tertiary" onClick={() => onPreview(null)}>
          取消
        </Button>
        <Button
          variant="primary"
          disabled={disabled || conflict || Boolean(invalid) || sameStyle(saved, style)}
          onClick={() => {
            onApply(style);
            onPreview(null);
          }}
        >
          应用
        </Button>
      </div>
    </div>
  );
}
