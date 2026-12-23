import { quietButton } from "./control_kit.tsx";

/** Why a panel opened on request came back empty, with the way to ask again. */
export function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <p role="alert" className="text-negative">
        {message}
      </p>
      <button type="button" onClick={onRetry} className={`-ml-1.5 ${quietButton}`}>
        重试
      </button>
    </div>
  );
}
