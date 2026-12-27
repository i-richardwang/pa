import { ChevronDownIcon } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import { Button, Input, Menu, MenuItem, MenuPopup, MenuTrigger } from "#/ui/index";

/** Publishing and saving both allow a new domain or a name from the official catalog. */
export function MetricDomainInput({
  id,
  units,
  value,
  onChange,
  disabled,
}: {
  id?: string;
  units?: readonly { domain?: string | null }[];
  value: string;
  onChange: (name: string) => void;
  disabled?: boolean;
}): ReactElement {
  const domains = useMemo(
    () => [...new Set((units ?? []).flatMap((unit) => unit.domain?.trim() || []))],
    [units],
  );
  return (
    <div className="relative">
      <Input
        id={id}
        disabled={disabled}
        className={domains.length ? "pr-9!" : undefined}
        maxLength={60}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {domains.length > 0 && (
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label="选择已有业务域"
                title="选择已有业务域"
                disabled={disabled}
                variant="tertiary-subtle"
                size="icon-xs"
                className="absolute! top-1/2 right-1 -translate-y-1/2"
              />
            }
          >
            <ChevronDownIcon aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end">
            {domains.map((name) => (
              <MenuItem key={name} onClick={() => onChange(name)}>
                {name}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
