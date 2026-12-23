import { LoadingMark } from "@pa/result-view";
import type { ApiKey } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { apiKeysQueryOptions, useCreateApiKeyMutation, useRevokeApiKeyMutation } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  CheckboxField,
  CopyButton,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Form,
  FormError,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
  TimeText,
  ToggleGroup,
  ToggleGroupItem,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";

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

type IssuedKey = { key: string; name: string };

const STEP_TITLES = { list: "API 密钥", create: "新建 API 密钥", issued: "密钥已创建" };

/** The longest name the key store takes. */
const MAX_NAME_LENGTH = 32;

/** Creating a key happens in the same dialog as the list, which the last step returns to. */
export function ApiKeysDialog({ open, onOpenChange }: ApiKeysDialogProps): ReactElement {
  const keysQuery = useQuery({
    ...apiKeysQueryOptions,
    enabled: open,
  });
  const revokeMutation = useRevokeApiKeyMutation();

  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<IssuedKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);

  const keys = keysQuery.data?.toSorted((a, b) => b.created_at.localeCompare(a.created_at));
  const locked = issued !== null && !saved;
  const step = issued ? "issued" : creating ? "create" : "list";

  // The control that turned the step is gone with it, so the new heading takes the focus.
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (step !== "create") heading.current?.focus();
  }, [step]);

  function showList(): void {
    setCreating(false);
    setIssued(null);
    setSaved(false);
  }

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
      onError: (error) => toastMutationFailure(`吊销「${target.name || "未命名"}」失败`, error),
    });
  }

  return (
    <>
      <Dialog
        disablePointerDismissal={locked}
        onOpenChange={(next, details) => {
          if (!next && locked) {
            details.cancel();
            return;
          }
          onOpenChange(next);
        }}
        onOpenChangeComplete={(next) => {
          if (!next) showList();
        }}
        open={open}
      >
        <DialogPopup className="max-w-xl" showCloseButton={issued === null}>
          <DialogHeader>
            <DialogTitle className="outline-none" ref={heading} tabIndex={-1}>
              {STEP_TITLES[step]}
            </DialogTitle>
          </DialogHeader>
          {issued ? (
            <IssuedKeyStep
              issued={issued}
              onDone={showList}
              onSavedChange={setSaved}
              saved={saved}
            />
          ) : creating ? (
            <CreateKeyStep onCancel={showList} onIssued={setIssued} />
          ) : (
            <DialogPanel>
              <SheetSection>
                <div className="flex items-center justify-between gap-4">
                  <p className="text-pretty text-secondary text-xs leading-5">
                    让 AI 客户端或脚本以你的权限访问 PA。
                  </p>
                  <Button onClick={() => setCreating(true)} variant="primary">
                    <PlusIcon aria-hidden="true" />
                    新建密钥
                  </Button>
                </div>
                {keysQuery.error ? (
                  <LoadFailure error={keysQuery.error} retry={() => void keysQuery.refetch()} />
                ) : null}
                {keysQuery.isPending && !keys ? (
                  <LoadingMark className="py-6" />
                ) : keys && keys.length > 0 ? (
                  <ul aria-label="API 密钥" className="-mx-2 flex flex-col">
                    {keys.map((item) => (
                      <ApiKeyRow
                        busy={revokeMutation.isPending}
                        item={item}
                        key={item.id}
                        onRevoke={() => setRevokeTarget(item)}
                      />
                    ))}
                  </ul>
                ) : keys ? (
                  <p className="py-4 text-tertiary text-xs">还没有密钥</p>
                ) : null}
              </SheetSection>
              <SheetSection title="接入 AI 客户端">
                <ClientSetup />
              </SheetSection>
            </DialogPanel>
          )}
        </DialogPopup>
      </Dialog>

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
              吊销密钥
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** One key on one line: what it is, whether it is in use, and when it stops working. */
function ApiKeyRow({
  item,
  busy,
  onRevoke,
}: {
  item: ApiKey;
  busy: boolean;
  onRevoke: () => void;
}): ReactElement {
  const expired = item.expires_at !== null && new Date(item.expires_at).getTime() < Date.now();
  const name = item.name || "未命名";
  return (
    <li className="flex min-h-12 items-center gap-3 border-trans-10 px-2 py-2 text-xs not-first:border-t-0.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-book text-sm" title={name}>
          {name}
        </span>
        <span className="truncate text-secondary">
          {item.prefix ? <span>{item.prefix}…</span> : null}
          {item.prefix ? " · " : null}
          {item.last_request ? (
            <>
              最近使用 <TimeText value={item.last_request} />
            </>
          ) : (
            <span>未使用</span>
          )}
        </span>
      </div>
      {expired ? (
        <Badge variant="warning">已过期</Badge>
      ) : (
        <span className="shrink-0 text-secondary">
          {item.expires_at === null ? (
            "永不过期"
          ) : (
            <>
              <TimeText value={item.expires_at} /> 到期
            </>
          )}
        </span>
      )}
      <Button
        aria-label={`吊销 ${name}`}
        className="text-secondary md:hover:bg-negative-surface md:hover:text-negative-strong"
        disabled={busy}
        onClick={onRevoke}
        size="xs"
        variant="tertiary"
      >
        吊销
      </Button>
    </li>
  );
}

function CreateKeyStep({
  onCancel,
  onIssued,
}: {
  onCancel: () => void;
  onIssued: (key: IssuedKey) => void;
}): ReactElement {
  const [name, setName] = useState("");
  const [expiryValue, setExpiryValue] = useState(DEFAULT_EXPIRY_VALUE);
  const createMutation = useCreateApiKeyMutation();

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (createMutation.isPending) return;
    const trimmedName = name.trim();
    const selected = EXPIRY_OPTIONS.find((option) => option.value === expiryValue);
    createMutation.mutate(
      { name: trimmedName, expires_in_days: selected?.days ?? null },
      {
        onSuccess: (created) => onIssued({ key: created.key, name: created.name || trimmedName }),
      },
    );
  }

  return (
    <Form className="contents" onSubmit={handleSubmit}>
      <DialogPanel className="grid gap-4">
        <Field validate={(value) => (String(value).trim() ? null : "请填写名称")}>
          <FieldLabel htmlFor="api-key-name">名称</FieldLabel>
          <Input
            autoFocus
            id="api-key-name"
            maxLength={MAX_NAME_LENGTH}
            onChange={(event) => {
              setName(event.target.value);
              createMutation.reset();
            }}
            placeholder="如：桌面端"
            value={name}
          />
          <FieldError />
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
      </DialogPanel>
      <FormError>{errorText(createMutation.error)}</FormError>
      <DialogFooter>
        <Button onClick={onCancel} variant="tertiary">
          取消
        </Button>
        <Button loading={createMutation.isPending} type="submit" variant="primary">
          创建密钥
        </Button>
      </DialogFooter>
    </Form>
  );
}

function IssuedKeyStep({
  issued,
  saved,
  onSavedChange,
  onDone,
}: {
  issued: IssuedKey;
  saved: boolean;
  onSavedChange: (next: boolean) => void;
  onDone: () => void;
}): ReactElement {
  return (
    <>
      <DialogPanel>
        <SheetSection>
          <p className="text-secondary text-xs leading-5">
            「{issued.name}」的完整密钥只显示这一次，请现在复制保存。
          </p>
          <div className="flex items-center gap-2 rounded-lg bg-surface-secondary py-2 pr-2 pl-3">
            <code className="min-w-0 flex-1 select-text break-all font-mono text-2xs leading-5">
              {issued.key}
            </code>
            <CopyButton label="复制密钥" value={issued.key} variant="secondary" />
          </div>
        </SheetSection>
        <SheetSection title="接入 AI 客户端">
          <ClientSetup apiKey={issued.key} />
        </SheetSection>
      </DialogPanel>
      <DialogFooter className="flex-col gap-4 sm:justify-between">
        <CheckboxField
          checked={saved}
          className="text-xs"
          label="我已安全保存此密钥"
          onCheckedChange={(next) => onSavedChange(next === true)}
        />
        <Button disabled={!saved} onClick={onDone} variant="primary">
          完成
        </Button>
      </DialogFooter>
    </>
  );
}

const MCP_CLIENTS = [
  { value: "cursor", label: "Cursor" },
  { value: "claude", label: "Claude Desktop" },
  { value: "codex", label: "Codex" },
  { value: "other", label: "其他" },
] as const;
type McpClient = (typeof MCP_CLIENTS)[number]["value"];

/** How to connect one client at a time; with a freshly issued key the snippet is ready to paste. */
function ClientSetup({ apiKey }: { apiKey?: string }): ReactElement {
  const [client, setClient] = useState<McpClient>("cursor");
  const url = `${typeof window === "undefined" ? "" : window.location.origin}/mcp`;
  const authorization = `Bearer ${apiKey ?? "<YOUR_API_KEY>"}`;
  const keyNote = apiKey ? "" : "，并把 <YOUR_API_KEY> 换成你的密钥";
  const guide = {
    cursor: {
      note: `写入 ~/.cursor/mcp.json${keyNote}。`,
      config: JSON.stringify(
        { mcpServers: { pa: { url, headers: { Authorization: authorization } } } },
        null,
        2,
      ),
    },
    claude: {
      note: "在「设置 → 连接器 → 添加自定义连接器」中填写这个地址，再按提示登录，不需要密钥。",
      config: url,
    },
    codex: {
      note: `写入 ~/.codex/config.toml${keyNote}。`,
      config: `[mcp_servers.pa]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(authorization)} }`,
    },
    other: {
      note: `以 Streamable HTTP 连接这个地址，请求头带上密钥${keyNote}。`,
      config: `${url}\nAuthorization: ${authorization}`,
    },
  }[client];
  return (
    <>
      <ToggleGroup
        aria-label="AI 客户端"
        onValueChange={(next) => next && setClient(next)}
        size="small"
        value={client}
      >
        {MCP_CLIENTS.map((item) => (
          <ToggleGroupItem key={item.value} value={item.value}>
            {item.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <p className="text-secondary text-xs leading-5">{guide.note}</p>
      <div className="relative rounded-lg bg-surface-secondary">
        <pre className="pa-fade-x select-text overflow-x-auto py-2.5 pr-12 pl-3 font-mono text-2xs leading-5">
          {guide.config}
        </pre>
        <CopyButton
          className="absolute end-1.5 top-1.5 bg-surface-secondary"
          iconOnly
          label={client === "claude" ? "复制连接器地址" : "复制配置"}
          value={guide.config}
        />
      </div>
    </>
  );
}
