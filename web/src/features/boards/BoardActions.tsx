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
import {
  Button,
  HeaderTextAction,
  MenuItem,
  PopupSection,
  RowMenu,
  toastManager,
} from "#/ui/index";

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
      className="@max-xl/page:px-2"
      disabled={disabled}
      onClick={onClick}
      ref={ref}
      title={label}
    >
      {icon}
      <span className="@max-xl/page:hidden">{label}</span>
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
    <MenuItem className="data-disabled:opacity-100" disabled={blocked !== null} onClick={onClick}>
      {icon}
      <span className="flex min-w-0 flex-col">
        <span className="in-data-disabled:text-disabled">{label}</span>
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
      <Button
        aria-label="复制链接"
        className="max-sm:hidden"
        onClick={copyLink}
        size="icon"
        title="复制链接"
        variant="tertiary"
      >
        <LinkIcon aria-hidden="true" />
      </Button>
      <RowMenu label="看板操作" reveal="always">
        <MenuItem className="sm:hidden" onClick={copyLink}>
          <LinkIcon aria-hidden="true" />
          复制链接
        </MenuItem>
        <MenuItem onClick={onPresent}>
          <PresentationIcon aria-hidden="true" />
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
                  label="冻结为定稿汇报"
                  onClick={owner.onFreeze}
                />
              ) : null}
              <MenuItem onClick={owner.onSettings}>
                <SettingsIcon aria-hidden="true" />
                看板设置
              </MenuItem>
            </PopupSection>
            <PopupSection>
              <MenuItem onClick={owner.onArchive}>
                <ArchiveIcon aria-hidden="true" />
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
  onAddView,
  onAddText,
  onDone,
  doneButton,
  saving,
}: {
  doneButton: Ref<HTMLButtonElement>;
  saving: boolean;
  onAddView: () => void;
  onAddText: () => void;
  onDone: () => void;
}): ReactElement {
  return (
    <div className="flex items-center gap-1" data-titlebar="alone">
      <TitlebarAction
        disabled={saving}
        icon={<PlusIcon aria-hidden="true" />}
        label="添加视图"
        onClick={onAddView}
      />
      <TitlebarAction
        disabled={saving}
        icon={<TypeIcon aria-hidden="true" />}
        label="添加文本"
        onClick={onAddText}
      />
      <Button className="mx-1" ref={doneButton} onClick={onDone} loading={saving} variant="primary">
        完成
      </Button>
    </div>
  );
}
