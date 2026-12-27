// 等原生弹窗记住返回位置并接到焦点，再交给首个输入框。触屏保留弹窗焦点，避免弹出键盘。
export function focusDialogInput(input: HTMLInputElement | null) {
  if (!input || window.matchMedia?.("(pointer: coarse)").matches) return;
  const dialog = input.closest('[role="dialog"]');
  if (!dialog) return;
  const focus = () => {
    if (document.activeElement === dialog && input.isConnected)
      input.focus({ preventScroll: true });
  };
  if (document.activeElement === dialog) focus();
  else dialog.addEventListener("focus", focus, { once: true });
  return () => dialog.removeEventListener("focus", focus);
}
