import { ListFilterIcon, XIcon } from "lucide-react";
import { useRef } from "react";
import { ListControlCategory, Magpie } from "#/ui/index";

export const ALL_DOMAINS = "";

// The two surfaces place the active filter in different rows. Its trigger owns the return focus.
export function useDomainPicker(
  domains: readonly string[],
  chosen: string,
  change: (value: string) => void,
  compact = true,
) {
  const trigger = useRef<HTMLButtonElement>(null);
  const value = domains.includes(chosen) ? chosen : ALL_DOMAINS;
  const active = value !== ALL_DOMAINS;
  const clear = () => change(ALL_DOMAINS);
  const control =
    domains.length > 1 || active ? (
      <ListControlCategory
        ref={trigger}
        aria-label="业务域"
        icon={compact ? <ListFilterIcon /> : undefined}
        active={active}
        iconOnly={compact}
        onValueChange={change}
        options={[
          { value: ALL_DOMAINS, label: "全部业务域" },
          ...domains.map((name) => ({ value: name, label: name })),
        ]}
        value={value}
      />
    ) : null;
  const chip =
    compact && active ? (
      <Magpie.Button
        size="sm"
        variant="secondary"
        icon={<XIcon />}
        iconPosition="end"
        className="min-w-0 max-w-full"
        aria-label={`清除业务域筛选：${value}`}
        onClick={() => {
          trigger.current?.focus({ preventScroll: true });
          clear();
        }}
      >
        <span className="truncate">{value}</span>
      </Magpie.Button>
    ) : null;
  return { control, chip, narrowing: { value, active, clear } };
}
