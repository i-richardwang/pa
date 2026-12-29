import {
  ArchiveIcon,
  CopyIcon,
  LinkIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  PresentationIcon,
  SettingsIcon,
  TypeIcon,
} from "lucide-react";
import type { ReactElement, ReactNode, Ref } from "react";
import { copyText } from "#/lib/clipboard";
import { HeaderTextAction, MenuItem, PopupSection, RowMenu, toastManager } from "#/ui/index";

function copyLink(): void {
  void copyText(window.location.href).then((copied) =>
    toastManager.add(
      copied
        ? { type: "success", title: "链接已复制" }
        : { type: "error", title: "无法写入剪贴板，请手动复制地址栏链接" },
    ),
  );
}

/** Icon and words where there is room; on a phone the icon alone, so that the title keeps its place. */
function TitlebarAction({
  icon,
  label,
  onClick,
  ref,
  disabled,
}: {
  ref?: Ref<HTMLButtonElement>;
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}): ReactElement {
  return (
    <HeaderTextAction
      aria-label={label}
      compact
      icon={icon}
      disabled={disabled}
      onClick={onClick}
      ref={ref}
      title={label}
    >
      {label}
    </HeaderTextAction>
  );
}

/** A menu item that says why it cannot be used right now. */
function BlockableItem({
  icon,
  label,
  blocked,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  blocked: string | null;
  onClick: () => void;
}): ReactElement {
  return (
    <MenuItem icon={icon} disabled={blocked !== null} onClick={onClick}>
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        {blocked ? <span className="text-2xs text-secondary">{blocked}</span> : null}
      </span>
    </MenuItem>
  );
}

type OwnerActions = {
  editButton: Ref<HTMLButtonElement>;
  onEdit: () => void;
  onSettings: () => void;
  onArchive: () => void;
  /** Absent on a board that is frozen already. */
  onFreeze?: () => void;
};

export function ReadingActions({
  owner,
  blocked,
  onCopy,
  onPresent,
}: {
  /** What only someone who may change the board is offered. */
  owner: OwnerActions | null;
  /** Why the board can be neither copied nor frozen as it stands. */
  blocked: string | null;
  onCopy: () => void;
  onPresent: () => void;
}): ReactElement {
  return (
    <>
      {owner ? (
        <TitlebarAction
          icon={<PencilIcon aria-hidden="true" />}
          label="编辑"
          onClick={owner.onEdit}
          ref={owner.editButton}
        />
      ) : null}
      <RowMenu label="看板操作" reveal="always">
        <MenuItem onClick={copyLink} icon={<LinkIcon />}>
          复制链接
        </MenuItem>
        <MenuItem onClick={onPresent} icon={<PresentationIcon />}>
          演示
        </MenuItem>
        <BlockableItem
          blocked={blocked}
          icon={<CopyIcon aria-hidden="true" />}
          label="复制看板"
          onClick={onCopy}
        />
        {owner ? (
          <>
            <PopupSection>
              {owner.onFreeze ? (
                <BlockableItem
                  blocked={blocked}
                  icon={<LockIcon aria-hidden="true" />}
                  label="定稿"
                  onClick={owner.onFreeze}
                />
              ) : null}
              <MenuItem onClick={owner.onSettings} icon={<SettingsIcon />}>
                看板设置
              </MenuItem>
            </PopupSection>
            <PopupSection>
              <MenuItem onClick={owner.onArchive} icon={<ArchiveIcon />}>
                归档
              </MenuItem>
            </PopupSection>
          </>
        ) : null}
      </RowMenu>
    </>
  );
}

export function EditingActions({
  empty,
  onAddView,
  onAddText,
  onDone,
  doneButton,
  saving,
  writing,
}: {
  doneButton: Ref<HTMLButtonElement>;
  empty: boolean;
  saving: boolean;
  writing: boolean;
  onAddView: () => void;
  onAddText: () => void;
  onDone: () => void;
}): ReactElement {
  return (
    <div className="flex items-center gap-1">
      {!empty && (
        <>
          <TitlebarAction
            disabled={saving || writing}
            icon={<PlusIcon aria-hidden="true" />}
            label="添加视图"
            onClick={onAddView}
          />
          <TitlebarAction
            disabled={saving || writing}
            icon={<TypeIcon aria-hidden="true" />}
            label="添加文本"
            onClick={onAddText}
          />
        </>
      )}
      <HeaderTextAction
        className="mx-1"
        ref={doneButton}
        onClick={onDone}
        loading={saving}
        disabled={writing}
        variant="primary"
      >
        完成
      </HeaderTextAction>
    </div>
  );
}
