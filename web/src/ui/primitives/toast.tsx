import { Toast } from "@base-ui/react/toast";
import { XIcon } from "lucide-react";
import type React from "react";
import { ToastRoot } from "./magpie/components/ui/contract/toast";
import { STATUS_ICONS, type StatusLevel } from "./status";

// 共用 Cromma 的通知栈，保留从页面外发出、撤销和撤回通知的能力。
export const toastManager: ReturnType<typeof Toast.createToastManager> = Toast.createToastManager();

export function ToastProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <ToastRoot toastManager={toastManager}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="cromma-toast-viewport" aria-label="通知">
          <Toasts />
        </Toast.Viewport>
      </Toast.Portal>
    </ToastRoot>
  );
}

function Toasts(): React.ReactElement {
  const { toasts } = Toast.useToastManager();
  return (
    <>
      {toasts.map((toast) => {
        const Icon =
          toast.type && toast.type in STATUS_ICONS ? STATUS_ICONS[toast.type as StatusLevel] : null;
        return (
          <Toast.Root
            className="cromma-toast"
            key={toast.id}
            toast={toast}
            swipeDirection={["left", "right"]}
          >
            <Toast.Content className="cromma-toast-content">
              {Icon && (
                <span className="cromma-toast-mark" aria-hidden="true">
                  <Icon className={toast.type === "error" ? "text-ink-danger" : undefined} />
                </span>
              )}
              <div className="cromma-toast-words">
                <Toast.Title className="cromma-toast-title" />
                <Toast.Description className="cromma-toast-description" />
              </div>
              {toast.actionProps && (
                <Toast.Action className="pa-focus h-8 shrink-0 cursor-pointer rounded-full bg-selected px-3 font-medium text-ink text-caption hover:bg-accent-pressed">
                  {toast.actionProps.children}
                </Toast.Action>
              )}
              <Toast.Close aria-label="关闭" className="cromma-toast-close">
                <XIcon className="size-4" />
              </Toast.Close>
            </Toast.Content>
          </Toast.Root>
        );
      })}
    </>
  );
}
