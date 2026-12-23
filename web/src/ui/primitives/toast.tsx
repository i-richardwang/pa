import { Toast } from "@base-ui/react/toast";
import { XIcon } from "lucide-react";
import type React from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { STATUS_ICONS, type StatusLevel } from "#/ui/primitives/status";

function upsertReplayClassName(toast: { type?: string; updateKey?: number }): string | undefined {
  const k = toast.updateKey ?? 0;
  if (k <= 0) return undefined;
  const isEven = k % 2 === 0;
  if (toast.type === "error") {
    return isEven ? "animate-toast-error-even" : "animate-toast-error-odd";
  }
  return isEven ? "animate-toast-success-even" : "animate-toast-success-odd";
}

function Toasts(): React.ReactElement {
  const { toasts } = Toast.useToastManager();

  return (
    <Toast.Portal data-slot="toast-portal">
      <Toast.Viewport
        className="fixed bottom-6 left-1/2 z-60 flex w-[calc(100%---spacing(8))] max-w-150 -translate-x-1/2 justify-center [--toast-inset:--spacing(6)] [--toast-side:1] max-md:top-14 max-md:bottom-auto max-md:[--toast-inset:--spacing(14)] max-md:[--toast-side:-1] md:w-[calc(100%---spacing(12))]"
        data-slot="toast-viewport"
      >
        {toasts.map((toast) => {
          const Icon =
            toast.type && toast.type in STATUS_ICONS
              ? STATUS_ICONS[toast.type as StatusLevel]
              : null;

          // 手机上底部是对话框的按钮和输入框，提示改从顶部落下，`--toast-side` 随之翻转所有方向。
          // 叠在后面的提示只露一条窄边：它们的宽度各不相同，照原样会从最前一条两侧伸出来。
          return (
            <Toast.Root
              className={cn(
                "absolute right-0 bottom-0 left-0 max-md:top-0 max-md:bottom-auto flex h-(--toast-calc-height) min-h-10 select-none justify-center",
                "z-[calc(9999-var(--toast-index))] [transition:transform_.5s_cubic-bezier(.22,1,.36,1),opacity_.5s,height_.15s]",
                "origin-[50%_calc(50%+50%*var(--toast-side)*min(var(--toast-index,0),1))]",
                "after:absolute after:bottom-full after:left-0 after:h-[calc(var(--toast-gap)+1px)] after:w-full max-md:after:top-full max-md:after:bottom-auto",
                "[--toast-calc-height:var(--toast-frontmost-height,var(--toast-height))] [--toast-gap:--spacing(3)] [--toast-peek:--spacing(3)] [--toast-scale:calc(max(0,1-(var(--toast-index)*.1)))] [--toast-shrink:calc(1-var(--toast-scale))]",
                "[--toast-calc-offset-y:calc(var(--toast-side)*-1*(var(--toast-offset-y)+var(--toast-index)*var(--toast-gap))+var(--toast-swipe-movement-y))]",
                "transform-[translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-var(--toast-side)*(var(--toast-index)*var(--toast-peek)+var(--toast-shrink)*var(--toast-calc-height))))_scale(var(--toast-scale))]",
                "data-limited:opacity-0",
                "data-expanded:h-(--toast-height)",
                "data-expanded:transform-[translateX(var(--toast-swipe-movement-x))_translateY(var(--toast-calc-offset-y))]",
                "data-starting-style:transform-[translateY(calc(var(--toast-side)*(100%+var(--toast-inset))))]",
                "data-ending-style:opacity-0",
                "data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateY(calc(var(--toast-side)*(100%+var(--toast-inset))))]",
                "data-ending-style:data-swipe-direction:transform-[translateY(calc(var(--toast-swipe-movement-y)+var(--toast-side)*(100%+var(--toast-inset))))]",
                "data-expanded:data-ending-style:data-swipe-direction:transform-[translateY(calc(var(--toast-swipe-movement-y)+var(--toast-side)*(100%+var(--toast-inset))))]",
                upsertReplayClassName(toast),
              )}
              key={toast.id}
              swipeDirection={["down", "up"]}
              toast={toast}
            >
              <Toast.Content
                className="group/toast pointer-events-auto flex h-full min-w-40 max-w-full items-center justify-between gap-4 overflow-hidden rounded-lg bg-[color-mix(in_srgb,var(--surface-elevated),var(--surface-primary)_calc(5%*max(0,var(--toast-index,0))))] py-1.5 pr-2 pl-4 text-sm text-primary [color-scheme:dark] data-behind:not-data-expanded:pointer-events-none data-behind:not-data-expanded:max-w-36 data-behind:not-data-expanded:min-w-36 data-expanded:bg-surface-elevated"
                data-slot="toast-content"
              >
                <div className="flex min-w-0 gap-2 transition-opacity duration-250 group-data-behind/toast:opacity-0 group-data-expanded/toast:opacity-100">
                  {Icon && (
                    <div
                      className="[&>svg]:h-lh [&>svg]:w-4 [&_svg]:pointer-events-none [&_svg]:shrink-0"
                      data-slot="toast-icon"
                    >
                      <Icon className="in-data-[type=error]:text-negative in-data-[type=info]:text-highlight in-data-[type=success]:text-positive in-data-[type=warning]:text-yellow-strong" />
                    </div>
                  )}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <Toast.Title className="font-book" data-slot="toast-title" />
                    <Toast.Description
                      className="text-secondary text-2xs"
                      data-slot="toast-description"
                    />
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 transition-opacity duration-250 group-data-behind/toast:opacity-0 group-data-expanded/toast:opacity-100">
                  {toast.actionProps && (
                    <Toast.Action
                      className="pa-focus h-7 rounded-md bg-trans-5 px-3 font-book text-primary hover:bg-trans-10"
                      data-slot="toast-action"
                    >
                      {toast.actionProps.children}
                    </Toast.Action>
                  )}
                  <Toast.Close
                    aria-label="关闭"
                    data-slot="toast-close"
                    render={
                      <Button className="shrink-0" size="icon-sm" variant="tertiary-subtle" />
                    }
                  >
                    <XIcon className="size-4" />
                  </Toast.Close>
                </div>
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export const toastManager: ReturnType<typeof Toast.createToastManager> = Toast.createToastManager();

export function ToastProvider({ children, ...props }: Toast.Provider.Props): React.ReactElement {
  return (
    <Toast.Provider toastManager={toastManager} {...props}>
      {children}
      <Toasts />
    </Toast.Provider>
  );
}
