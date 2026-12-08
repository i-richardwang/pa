import type { ReactNode } from "react";

// 样式须与控制台内容区图标按钮保持一致（28px 方形圆角）
export function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-secondary hover:bg-trans-5 hover:text-primary pa-focus [&_svg]:size-4"
    >
      {children}
    </button>
  );
}
