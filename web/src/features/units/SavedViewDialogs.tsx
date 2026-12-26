import type { ArtifactView } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { artifactDriftOptions, useAssetMutation, useUpgradeArtifactMutation } from "#/queries";
import { ChoiceLine, VISIBILITY_OPTIONS } from "#/shared/Choice";
import { DriftInspector } from "#/shared/DriftInspector";
import { DriftUpgradeActions, type UpgradeTarget } from "#/shared/DriftUpgradeActions";
import {
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldLabel,
  Form,
  Hint,
  Input,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";
import { QueryState } from "./QueryState";

export function SavedViewEditor({
  artifact,
  close,
}: {
  artifact: ArtifactView;
  close: () => void;
}): ReactElement {
  const [title, setTitle] = useState(artifact.title);
  const [visibility, setVisibility] = useState(artifact.visibility);
  const change = useAssetMutation();
  const save = () =>
    change.mutate(
      {
        id: artifact.id,
        patch: { title: title.trim(), visibility },
      },
      {
        onSuccess: close,
        onError: (reason) => toastMutationFailure("保存失败", reason),
      },
    );
  return (
    <Dialog onOpenChange={(open) => !open && close()} open>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>编辑视图</DialogTitle>
        </DialogHeader>
        <Form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim() && !change.isPending) save();
          }}
        >
          <DialogPanel className="flex flex-col gap-4">
            <Field>
              <FieldLabel>名称</FieldLabel>
              <Input maxLength={200} onChange={(e) => setTitle(e.target.value)} value={title} />
            </Field>
            <ChoiceLine
              label="谁能看"
              onChange={setVisibility}
              options={VISIBILITY_OPTIONS}
              value={visibility}
            />
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              disabled={!title.trim()}
              loading={change.isPending}
              type="submit"
              variant="primary"
            >
              保存
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}

/** A saved view against the latest logic and data; its owner may move either lagging pin or both. */
export function SavedViewDriftSheet({
  artifact,
  close,
}: {
  artifact: ArtifactView;
  close: () => void;
}): ReactElement {
  const compare = useQuery(artifactDriftOptions(artifact.id));
  const change = useUpgradeArtifactMutation();
  const upgrade = (target: UpgradeTarget) =>
    change.mutate(
      { id: artifact.id, target },
      {
        onError: (reason) => toastMutationFailure("升级失败", reason),
        onSuccess: () => {
          toastManager.add({ type: "success", title: `已升级「${artifact.title}」` });
          close();
        },
      },
    );
  return (
    <Sheet onOpenChange={(open) => !open && close()} open>
      <SheetPopup className="sm:max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>版本对比</SheetTitle>
          <SheetDescription>{artifact.title}</SheetDescription>
        </SheetHeader>
        <SheetPanel>
          {compare.error || !compare.data ? (
            <QueryState query={compare} />
          ) : (
            <DriftInspector {...compare.data} />
          )}
        </SheetPanel>
        {compare.data || compare.error ? (
          // Without a comparison the view cannot be replayed as it was, which an upgrade settles.
          <footer className="shrink-0 border-trans-10 border-t-0.5 px-6 py-3 empty:hidden">
            {artifact.owner === "self" ? (
              <DriftUpgradeActions
                drift={(!compare.error && compare.data?.drift) || artifact.drift}
                note="引用此视图的经营看板会一起更新，定稿汇报不受影响。"
                onUpgrade={upgrade}
                pending={change.isPending ? change.variables.target : null}
              />
            ) : (
              <Hint>只有所有者可以升级。在自己的看板中升级时，会先复制一份。</Hint>
            )}
          </footer>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
