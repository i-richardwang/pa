import {
  DIVERGING_PALETTES,
  formatCell,
  isRateFormat,
  SERIES_COLORS,
  shadingStops,
  type TableShadingDefaults,
  useDarkTheme,
} from "@pa/result-view";
import {
  shadingPaletteNames,
  type TableShadingPreferences,
  tableShadingPreferences,
} from "@pa/semantic";
import { ArrowDownUpIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import {
  Button,
  ColorPill,
  ColorScale,
  ColorScaleStop,
  ColorScaleTick,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  PopupTitle,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";

const THRESHOLD_LABELS = { min: "下限", mid: "中点", max: "上限" } as const;
type ThresholdKey = keyof typeof THRESHOLD_LABELS;

const UNIT_BY_FORMAT: Record<string, string> = {
  percent: "%",
  percentage_point: "pp",
};

const FAMILY_TILE =
  "pa-focus flex cursor-pointer items-center rounded-md border border-pa-line p-3 transition-colors duration-150 hover:border-pa-line-hover aria-pressed:border-pa-focus-strong";
const DIVERGING_TILE =
  "pa-focus flex cursor-pointer items-center rounded-xl border border-pa-line p-1 transition-colors duration-150 hover:border-pa-line-hover aria-pressed:border-pa-focus-strong";

function divergingNameOf(palette: string) {
  return shadingPaletteNames.find((name) => name === palette);
}

export function TableShadingSettings({
  shading,
  defaults,
  onChange,
}: {
  shading: TableShadingPreferences;
  defaults: TableShadingDefaults | null;
  onChange: (patch: Partial<TableShadingPreferences>) => void;
}): React.ReactElement {
  const isDark = useDarkTheme();
  const [thresholdError, setThresholdError] = useState<string | null>(null);

  const diverging = divergingNameOf(shading.palette);
  const flipped = Boolean(shading.flipped);
  const stops = shadingStops(shading.palette, flipped, isDark);
  const keys: ThresholdKey[] = diverging ? ["min", "mid", "max"] : ["min", "max"];
  const format = defaults?.format ?? "number";
  const decimals = defaults?.decimals;
  const rate = isRateFormat(format);
  const scale = rate ? 100 : 1;
  const unit = UNIT_BY_FORMAT[format] ?? "";

  const readout = (key: ThresholdKey) => {
    const value = shading.thresholds?.[key] ?? defaults?.scale[key];
    return value === undefined ? THRESHOLD_LABELS[key] : formatCell(value, "", format, decimals);
  };

  const plain = (value: number | undefined) =>
    value === undefined ? "" : String(Number((value * scale).toFixed(decimals ?? 1)));

  const setThreshold = (key: ThresholdKey, raw: string) => {
    const thresholds = { ...shading.thresholds };
    const trimmed = raw.trim();
    if (trimmed === "") {
      delete thresholds[key];
    } else {
      const value = Number(trimmed) / scale;
      if (!Number.isFinite(value)) {
        setThresholdError(`请输入有效的${THRESHOLD_LABELS[key]}数值`);
        return;
      }
      thresholds[key] = value;
    }
    const nextThresholds = Object.keys(thresholds).length > 0 ? thresholds : undefined;
    const candidate: TableShadingPreferences = {
      ...shading,
      ...(nextThresholds ? { thresholds: nextThresholds } : { thresholds: undefined }),
    };
    const parsed = tableShadingPreferences.safeParse(candidate);
    if (!parsed.success) {
      setThresholdError(parsed.error.issues[0]?.message ?? "色阶阈值范围无效");
      return;
    }
    setThresholdError(null);
    onChange({ thresholds: nextThresholds });
  };

  return (
    <Popover>
      <PopoverTrigger
        aria-label="热力配色"
        className="pa-focus w-40 cursor-pointer rounded-md p-2 pb-1 text-left hover:bg-pa-surface"
      >
        <span className="relative block">
          <ColorScale outlined stops={stops} />
          <span className="absolute top-1 flex w-full justify-between px-1">
            {keys.map((key) => (
              <ColorScaleTick key={key} />
            ))}
          </span>
        </span>
        <span className="grid min-h-5 auto-cols-fr grid-flow-col px-0.5 pt-0.5 text-2xs text-pa-faint tabular-nums">
          {keys.map((key) => (
            <span className="truncate text-center first:text-left last:text-right" key={key}>
              {readout(key)}
            </span>
          ))}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        className="p-1.5"
        data-slot="table-shading-settings"
        width="settings"
      >
        <PopupTitle>热力色阶</PopupTitle>
        <div className="flex justify-center gap-2 py-2">
          <button
            aria-label="单色深浅"
            aria-pressed={!diverging}
            className={FAMILY_TILE}
            onClick={() => {
              if (diverging) {
                setThresholdError(null);
                onChange({ palette: SERIES_COLORS[0] });
              }
            }}
            type="button"
          >
            <ColorScale
              className="size-6 rounded-sm"
              stops={shadingStops(SERIES_COLORS[0], flipped, isDark)}
            />
          </button>
          <button
            aria-label="双向色阶"
            aria-pressed={Boolean(diverging)}
            className={FAMILY_TILE}
            onClick={() => {
              if (!diverging) {
                setThresholdError(null);
                onChange({ palette: shadingPaletteNames[0] });
              }
            }}
            type="button"
          >
            <ColorScale
              className="size-6 rounded-sm"
              stops={shadingStops(shadingPaletteNames[0], flipped, isDark)}
            />
          </button>
        </div>

        {diverging ? (
          <div className="flex justify-center gap-2 py-2.5">
            {shadingPaletteNames.map((name) => (
              <button
                aria-label={DIVERGING_PALETTES[name].label}
                aria-pressed={name === shading.palette}
                className={DIVERGING_TILE}
                key={name}
                onClick={() => onChange({ palette: name })}
                type="button"
              >
                <ColorScale className="h-3 w-7" stops={shadingStops(name, flipped, isDark)} />
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap justify-center gap-1.5 py-2">
            {SERIES_COLORS.map((color, idx) => (
              <ColorPill
                aria-label={`单色方案 ${idx + 1}`}
                color={color}
                key={color}
                onClick={() => onChange({ palette: color })}
                selected={color.toLowerCase() === shading.palette.toLowerCase()}
              />
            ))}
          </div>
        )}

        <PopupSection label="自定义阈值">
          <div className="mx-3 mt-2 mb-3 flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label="翻转色阶"
                    aria-pressed={flipped}
                    onClick={() => onChange({ flipped: flipped ? undefined : true })}
                    size="icon-sm"
                    variant="subtle"
                  />
                }
              >
                <ArrowDownUpIcon />
              </TooltipTrigger>
              <TooltipPopup>翻转色阶方向</TooltipPopup>
            </Tooltip>

            <div className="relative">
              <div className="absolute top-0 bottom-0 flex w-4 flex-col justify-between">
                {[...keys].reverse().map((thresholdKey, pos) => {
                  const color = stops[stops.length - 1 - pos] ?? stops[0];
                  return <ColorScaleStop color={color} key={thresholdKey} />;
                })}
              </div>
              <div className="px-1.5 py-3">
                <ColorScale className={diverging ? "h-21" : "h-9.5"} stops={stops} vertical />
              </div>
            </div>

            <div className="flex flex-col gap-y-3">
              {[...keys].reverse().map((key) => (
                <div className="flex min-h-8 items-center gap-2" key={key}>
                  <span aria-hidden="true" className="h-px w-6 bg-pa-line" />
                  <span className="relative">
                    <Input
                      aria-label={`着色${THRESHOLD_LABELS[key]}`}
                      className={unit ? "w-20 pr-7" : "w-20"}
                      defaultValue={plain(shading.thresholds?.[key])}
                      inputMode="decimal"
                      key={`${key}:${shading.thresholds?.[key] ?? ""}`}
                      onBlur={(event) => setThreshold(key, event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.currentTarget.blur();
                      }}
                      placeholder={plain(defaults?.scale[key])}
                      size="sm"
                    />
                    {unit ? (
                      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-pa-faint text-xs">
                        {unit}
                      </span>
                    ) : null}
                  </span>
                  <span className="w-10 text-pa-muted text-xs">{THRESHOLD_LABELS[key]}</span>
                </div>
              ))}
            </div>
          </div>
          {thresholdError ? (
            <p className="px-3 pb-2 text-pa-danger-fg text-xs" role="alert">
              {thresholdError}
            </p>
          ) : null}
        </PopupSection>
      </PopoverPopup>
    </Popover>
  );
}
