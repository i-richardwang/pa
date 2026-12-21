import type { ApiKey } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, type ReactElement, useState } from "react";
import { errorText } from "#/lib/errors";
import { apiKeysQueryOptions, useCreateApiKeyMutation, useRevokeApiKeyMutation } from "#/queries";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldError,
  FieldLabel,
  Form,
  Input,
  RowBadge,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
  ViewPageLoading,
} from "#/ui/index";
import { formatDateTime } from "./auth_format";

type ApiKeysDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type ExpiryOption = {
  value: string;
  label: string;
  days: number | null;
};

const EXPIRY_OPTIONS: readonly ExpiryOption[] = [
  { value: "30", label: "30 天", days: 30 },
  { value: "90", label: "90 天", days: 90 },
  { value: "180", label: "180 天", days: 180 },
  { value: "365", label: "365 天", days: 365 },
  { value: "never", label: "永不过期", days: null },
];

const DEFAULT_EXPIRY_VALUE = "90";

export function ApiKeysDialog({ open, onOpenChange }: ApiKeysDialogProps): ReactElement {
  const keysQuery = useQuery({
    ...apiKeysQueryOptions,
    enabled: open,
  });
  const revokeMutation = useRevokeApiKeyMutation();

  const [createOpen, setCreateOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);

  const error = errorText(keysQuery.error) ?? errorText(revokeMutation.error);
  const keys = keysQuery.data;

  function handleConfirmRevoke(): void {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevokeTarget(null);
    revokeMutation.mutate(target.id, {
      onSuccess: () => {
        toastManager.add({
          type: "success",
          title: `已吊销「${target.name || "未命名"}」`,
        });
      },
    });
  }

  return (
    <>
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogPopup className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>API 密钥</DialogTitle>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-secondary text-xs leading-5">
                在 AI 客户端或脚本中通过{" "}
                <code className="rounded-sm bg-trans-5 px-1.5 py-0.5 font-mono text-2xs text-primary">
                  Authorization: Bearer &lt;key&gt;
                </code>{" "}
                接入 /mcp。
              </p>
              <Button onClick={() => setCreateOpen(true)} variant="primary">
                <PlusIcon aria-hidden="true" />
                新建密钥
              </Button>
            </div>
            {error ? (
              <Alert variant="error">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            ) : null}
            <McpConfig />{" "}
            {keysQuery.isPending && !keys ? (
              <div className="py-10">
                <ViewPageLoading />
              </div>
            ) : !keys || keys.length === 0 ? (
              <EmptyPanel icon={<KeyRoundIcon aria-hidden="true" />} text="暂无 API 密钥" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>名称</TableHead>
                    <TableHead className="hidden sm:table-cell">创建时间</TableHead>
                    <TableHead className="hidden md:table-cell">最近使用</TableHead>
                    <TableHead>到期时间</TableHead>
                    <TableHead className="w-20 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((item) => {
                    const expired =
                      item.expires_at !== null && new Date(item.expires_at).getTime() < Date.now();
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <RowBadge>
                              <KeyRoundIcon />
                            </RowBadge>
                            <div className="min-w-0">
                              <div className="truncate font-book text-primary">
                                {item.name || "（未命名）"}
                              </div>
                              <code className="block truncate font-mono text-tertiary text-2xs">
                                {item.prefix ? `${item.prefix}…` : "—"}
                              </code>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden text-secondary sm:table-cell">
                          {formatDateTime(item.created_at)}
                        </TableCell>
                        <TableCell className="hidden text-secondary md:table-cell">
                          {formatDateTime(item.last_request, "未使用")}
                        </TableCell>
                        <TableCell>
                          {item.expires_at === null ? (
                            <span className="text-secondary">永不过期</span>
                          ) : expired ? (
                            <Badge variant="warning">已过期</Badge>
                          ) : (
                            <span className="text-secondary">
                              {formatDateTime(item.expires_at)}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            aria-label={`吊销 ${item.name || "未命名"}`}
                            disabled={revokeMutation.isPending}
                            onClick={() => setRevokeTarget(item)}
                            size="xs"
                            variant="secondary-destructive"
                          >
                            <Trash2Icon aria-hidden="true" />
                            吊销
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>关闭</DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <CreateApiKeyDialog onClose={() => setCreateOpen(false)} open={createOpen} />

      <AlertDialog
        onOpenChange={(next) => {
          if (!next) setRevokeTarget(null);
        }}
        open={revokeTarget !== null}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>吊销「{revokeTarget?.name || "未命名"}」？</AlertDialogTitle>
            <AlertDialogDescription>
              使用此密钥的客户端与脚本会立即失去访问权限，且无法恢复，需要重新创建密钥。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
            <AlertDialogClose
              render={<Button onClick={handleConfirmRevoke} variant="primary-destructive" />}
            >
              确认吊销
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function CreateApiKeyDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): ReactElement {
  const [name, setName] = useState("");
  const [expiryValue, setExpiryValue] = useState(DEFAULT_EXPIRY_VALUE);
  const [issued, setIssued] = useState<{ key: string; name: string } | null>(null);
  const [saved, setSaved] = useState(false);

  const createMutation = useCreateApiKeyMutation();
  const formError = errorText(createMutation.error);
  const locked = issued !== null && !saved;

  function reset(): void {
    setName("");
    setExpiryValue(DEFAULT_EXPIRY_VALUE);
    setIssued(null);
    setSaved(false);
    createMutation.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || createMutation.isPending) return;
    const selected = EXPIRY_OPTIONS.find((option) => option.value === expiryValue);
    createMutation.mutate(
      {
        name: trimmedName,
        ...(selected?.days != null
          ? { expires_in_days: selected.days }
          : { expires_in_days: null }),
      },
      {
        onSuccess: (created) => {
          setIssued({ key: created.key, name: created.name || trimmedName });
        },
      },
    );
  }

  function handleDone(): void {
    reset();
    onClose();
  }

  return (
    <Dialog
      disablePointerDismissal={locked}
      onOpenChange={(next, details) => {
        if (next) return;
        if (locked) {
          details.cancel();
          return;
        }
        reset();
        onClose();
      }}
      open={open}
    >
      <DialogPopup showCloseButton={issued === null}>
        {issued ? (
          <IssuedKeyStep
            issued={issued}
            onDone={handleDone}
            onSavedChange={setSaved}
            saved={saved}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>新建 API 密钥</DialogTitle>
            </DialogHeader>
            <Form className="contents" onSubmit={handleSubmit}>
              <DialogPanel className="grid gap-4">
                <Field>
                  <FieldLabel htmlFor="api-key-name">名称</FieldLabel>
                  <Input
                    id="api-key-name"
                    onChange={(event) => setName(event.target.value)}
                    placeholder="如：桌面端"
                    required
                    value={name}
                  />
                </Field>
                <Select
                  items={EXPIRY_OPTIONS.map((option) => ({
                    label: option.label,
                    value: option.value,
                  }))}
                  onValueChange={(value) => {
                    if (typeof value === "string") setExpiryValue(value);
                  }}
                  value={expiryValue}
                >
                  <SelectTrigger label="有效期">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {EXPIRY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {formError ? (
                  <Field>
                    <FieldError match>{formError}</FieldError>
                  </Field>
                ) : null}
              </DialogPanel>
              <DialogFooter>
                <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
                <Button
                  disabled={name.trim().length === 0}
                  loading={createMutation.isPending}
                  type="submit"
                  variant="primary"
                >
                  创建密钥
                </Button>
              </DialogFooter>
            </Form>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function IssuedKeyStep({
  issued,
  saved,
  onSavedChange,
  onDone,
}: {
  issued: { key: string; name: string };
  saved: boolean;
  onSavedChange: (next: boolean) => void;
  onDone: () => void;
}): ReactElement {
  return (
    <>
      <DialogHeader>
        <DialogTitle>密钥已创建</DialogTitle>
      </DialogHeader>
      <DialogPanel className="grid gap-5">
        <Alert variant="warning">
          <AlertTitle>只显示这一次</AlertTitle>
          <AlertDescription>关闭窗口后将无法再次查看完整密钥，请立即复制保存。</AlertDescription>
        </Alert>

        <div className="flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-tertiary p-4">
          {issued.name ? <div className="font-book text-xs text-primary">{issued.name}</div> : null}
          <code className="min-w-0 select-text break-all rounded-md bg-surface-primary px-3 py-2 font-mono text-primary text-2xs">
            {issued.key}
          </code>
          <CopyButton className="self-start" label="复制密钥" value={issued.key} />
          <McpConfig apiKey={issued.key} />
        </div>
      </DialogPanel>
      <DialogFooter className="flex-col items-center gap-4 sm:justify-between sm:gap-2">
        <label
          className="flex cursor-pointer items-center gap-2 text-xs text-primary"
          htmlFor="api-key-saved"
        >
          <Checkbox
            checked={saved}
            id="api-key-saved"
            onCheckedChange={(next) => onSavedChange(next === true)}
          />
          我已安全保存此密钥
        </label>
        <Button disabled={!saved} onClick={onDone} variant="primary">
          完成
        </Button>
      </DialogFooter>
    </>
  );
}

function McpConfig({ apiKey = "<YOUR_API_KEY>" }: { apiKey?: string }) {
  const [expanded, setExpanded] = useState(false);
  const url = `${typeof window === "undefined" ? "" : window.location.origin}/mcp`;
  const headers = { Authorization: `Bearer ${apiKey}` };
  const json = JSON.stringify({ mcpServers: { pa: { type: "http", url, headers } } }, null, 2);
  const codex = JSON.stringify({ mcp_servers: { pa: { url, http_headers: headers } } }, null, 2);
  return (
    <div className="rounded-xl border border-trans-10 p-3 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        className="cursor-pointer font-medium"
        onClick={() => setExpanded(!expanded)}
      >
        MCP 客户端接入配置
      </button>
      {expanded && (
        <>
          <p className="my-2 text-secondary">
            Streamable HTTP ·{" "}
            {apiKey.startsWith("<") ? "替换密钥占位符" : "配置包含本次签发的密钥，请妥善保管"}
            。Claude Desktop 可在连接器中填写地址并通过 OAuth 授权。
          </p>
          <pre className="max-h-48 overflow-auto rounded-lg bg-surface-secondary p-2">{json}</pre>
          <div className="mt-2 flex flex-wrap gap-2">
            <CopyButton label="复制 Cursor / HTTP JSON" value={json} />
            <CopyButton label="复制 Claude Desktop HTTP JSON" value={json} />
            <CopyButton label="复制 Claude Desktop 地址" value={url} />
            <CopyButton label="复制 Codex JSON" value={codex} />
            <CopyButton
              label="复制 Codex TOML"
              value={
                "[mcp_servers.pa]\nurl = " +
                JSON.stringify(url) +
                "\nhttp_headers = { Authorization = " +
                JSON.stringify(headers.Authorization) +
                " }"
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
