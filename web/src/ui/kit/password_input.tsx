import { EyeIcon, EyeOffIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { Input } from "#/ui/primitives/input";

/** A password that can be read back while typing. Its button sits in the `relative` field around it. */
export function PasswordInput({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "type">): React.ReactElement {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Input className={cn("pr-9", className)} type={shown ? "text" : "password"} {...props} />
      <Button
        aria-label={shown ? "隐藏密码" : "显示密码"}
        className="absolute end-2 top-7 -translate-y-1/2"
        onClick={() => setShown((visible) => !visible)}
        size="icon"
        variant="tertiary-subtle"
      >
        {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
      </Button>
    </>
  );
}
