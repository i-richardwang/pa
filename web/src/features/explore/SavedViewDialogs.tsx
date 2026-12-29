import type { ArtifactView } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { artifactDriftOptions, useAssetMutation, useUpgradeArtifactMutation } from "#/queries";
import { VISIBILITY_OPTIONS } from "#/shared/choice_options";
import { DriftInspector } from "#/shared/DriftInspector";
import { DriftUpgradeActions, type UpgradeTarget } from "#/shared/DriftUpgradeActions";
import {
  ChoiceLine,
  useOverlayDraft,
  type OverlayControl,
  DialogClose,
  Hint,
  Input,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetTitle,
  toastManager,
  toastMutationFailure,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
} from "#/ui/index";
import { QueryState } from "#/shared/assets/QueryState";

export function SavedViewEditor({
  artifact,
  overlay,
}: {
  artifact: ArtifactView;
  overlay: OverlayControl;
}): ReactElement {
  const [title, setTitle] = useOverlayDraft(overlay.open, artifact.title);
  const [visibility, setVisibility] = useOverlayDraft(overlay.open, artifact.visibility);
  const change = useAssetMutation();
  const save = () =>
    change.mutate(
      {
        id: artifact.id,
        patch: { title: title.trim(), visibility },
      },
      {
        onSuccess: () => overlay.onOpenChange(false),
        onError: (reason) => toastMutationFailure("保存失败", reason),
      },
    );
  return (
    <Dialog busy={change.isPending} title="编辑视图" {...overlay}>
      <DialogForm
        onSubmit={(event) => {
          event.preventDefault();
          if (overlay.open && title.trim() && !change.isPending) save();
        }}
      >
        <DialogBody>
          <div className="flex flex-col gap-4" inert={change.isPending}>
            <Field label="名称">
              <Input maxLength={200} onChange={(e) => setTitle(e.target.value)} value={title} />
            </Field>
            <ChoiceLine
              label="谁能看"
              onChange={setVisibility}
              options={VISIBILITY_OPTIONS}
              value={visibility}
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose disabled={change.isPending} render={<Button variant="tertiary" />}>
            取消
          </DialogClose>
          <Button
            unavailable={!title.trim()}
            loading={change.isPending}
            type="submit"
            variant="primary"
          >
            保存
          </Button>
        </DialogFooter>
      </DialogForm>
    </Dialog>
  );
}

/** A saved view against the latest logic and data; its owner may move either lagging pin or both. */
export function SavedViewDriftSheet({
  artifact,
  overlay,
}: {
  artifact: ArtifactView;
  overlay: OverlayControl;
}): ReactElement {
  const compare = useQuery({ ...artifactDriftOptions(artifact.id), enabled: overlay.open });
  const change = useUpgradeArtifactMutation();
  const upgrade = (target: UpgradeTarget) => {
    if (!overlay.open || change.isPending) return;
    change.mutate(
      { id: artifact.id, target },
      {
        onError: (reason) => toastMutationFailure("升级失败", reason),
        onSuccess: () => {
          toastManager.add({ type: "success", title: `已升级「${artifact.title}」` });
          overlay.onOpenChange(false);
        },
      },
    );
  };
  return (
    <Sheet
      busy={change.isPending}
      {...overlay}
      header={
        <SheetHeader>
          <SheetTitle>版本对比</SheetTitle>
          <SheetDescription>{artifact.title}</SheetDescription>
        </SheetHeader>
      }
    >
      <SheetPanel>
        {compare.error || !compare.data ? (
          <QueryState query={compare} />
        ) : (
          <DriftInspector {...compare.data} />
        )}
      </SheetPanel>
      {compare.data || compare.error ? (
        // Without a comparison the view cannot be replayed as it was, which an upgrade settles.
        <footer className="shrink-0 border-hairline border-t px-6 py-3 empty:hidden">
          {artifact.owner === "self" ? (
            <DriftUpgradeActions
              drift={(!compare.error && compare.data?.drift) || artifact.drift}
              note="引用此视图的看板和报告会一起更新，已定稿的副本不受影响。"
              onUpgrade={upgrade}
              pending={change.isPending ? change.variables.target : null}
            />
          ) : (
            <Hint>只有所有者可以升级。在自己的看板中升级时，会先复制一份。</Hint>
          )}
        </footer>
      ) : null}
    </Sheet>
  );
}
